#!/usr/bin/env python3
"""Disposable, networkless PostgreSQL proof of SQL/CAS semantics, not a live app test.
No production environment values, data volumes, network, or paid API calls.
"""
import concurrent.futures
import json
from pathlib import Path
import subprocess
import time
import uuid

name = 'draw-offline-paid-test-' + uuid.uuid4().hex[:10]
volume = name + '-data'
root = Path(__file__).resolve().parents[2]
results = []

def command(args, **kwargs):
    return subprocess.run(args, check=True, capture_output=True, text=True, **kwargs)

def sql(text):
    return command(['docker', 'exec', '-i', name, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'offline'], input=text).stdout.strip()

try:
    command(['docker','volume','create',volume])
    command(['docker', 'run', '-d', '--name', name, '--network', 'none', '--memory', '256m', '--cpus', '0.5',
             '--pids-limit', '64', '--mount', 'type=volume,src='+volume+',dst=/var/lib/postgresql/data',
             '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_DB=offline',
             'postgres:16-alpine', '-c', 'shared_buffers=16MB', '-c', 'max_connections=24'])
    for _ in range(60):
        if 'PostgreSQL init process complete' in subprocess.run(['docker','logs',name],capture_output=True,text=True).stdout and subprocess.run(['docker', 'exec', name, 'psql', '-X', '-qAt', '-U', 'postgres', '-d', 'offline', '-c', 'SELECT 1'], capture_output=True).returncode == 0:
            break
        time.sleep(.5)
    else:
        raise RuntimeError('isolated DB readiness timed out')
    sql('CREATE TABLE "GeneratedImage" (id TEXT PRIMARY KEY);')
    sql('CREATE TABLE "GeneratedVideo" (id TEXT PRIMARY KEY);')
    # Use the committed migration, not a parallel proposal copy.
    sql((root/'backend/prisma/migrations/20261114090000_paid_protection_and_channel_pins/migration.sql').read_text())
    revision = 'a' * 64
    sql('''INSERT INTO "GenerationChannelSnapshot" (revision,"keyId",ciphertext) VALUES ('%s','test-key','encrypted-fixture-1');''' % revision)
    sql('''INSERT INTO "GeneratedImage" VALUES ('race'),('rollback'),('blocked');
INSERT INTO "PaidImageDispatch" ("taskId","requestHash","channelRevision","requestId") VALUES ('race','hash','%s','stable-request'),('rollback','hash','%s','rollback-request');''' % (revision, revision))
    claim = '''WITH claimed AS (UPDATE "PaidImageDispatch" SET state='sending',version=1
WHERE "taskId"='race' AND state='prepared' AND version=0 AND "requestId"='stable-request'
AND "requestHash"='hash' AND "channelRevision"='%s' RETURNING 1) SELECT count(*) FROM claimed;''' % revision
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        claims = list(pool.map(lambda _: sql(claim), range(8)))
    assert claims.count('1') == 1 and claims.count('0') == 7, claims
    results.append({'case': 'eight concurrent CAS claims', 'winners': 1})
    sql('''BEGIN; UPDATE "PaidImageDispatch" SET state='sending',version=1 WHERE "taskId"='rollback'; ROLLBACK;''')
    assert sql('SELECT state FROM "PaidImageDispatch" WHERE "taskId"=\'rollback\';') == 'prepared'
    results.append({'case': 'rollback leaves prepared state', 'pass': True})
    # Insert conflict with an uncommitted winner. A separate SELECT sees the winner
    # after conflict wait; it is not a same-statement snapshot CTE.
    writer = subprocess.Popen(['docker','exec','-i',name,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','offline'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    writer.stdin.write('''BEGIN; INSERT INTO "PaidImageDispatch" ("taskId","requestHash","channelRevision","requestId") VALUES ('blocked','hash','%s','winner');''' % revision + '''
SELECT 'inserted'; SELECT pg_sleep(1); COMMIT;\n''')
    writer.stdin.close()
    assert writer.stdout.readline().strip() == 'inserted'
    sql('''INSERT INTO "PaidImageDispatch" ("taskId","requestHash","channelRevision","requestId") VALUES ('blocked','hash','%s','loser') ON CONFLICT ("taskId") DO NOTHING;''' % revision)
    assert writer.wait(timeout=10) == 0
    assert sql('SELECT "requestId" FROM "PaidImageDispatch" WHERE "taskId"=\'blocked\';') == 'winner'
    results.append({'case': 'insert conflict winner read after commit', 'pass': True})
    try:
        sql('DELETE FROM "GeneratedImage" WHERE id=\'race\';')
        raise AssertionError('FK should block loss of unresolved journal')
    except subprocess.CalledProcessError:
        pass
    try:
        sql('UPDATE "PaidImageDispatch" SET "safeToRetry"=true WHERE "taskId"=\'race\';')
        raise AssertionError('sending must not permit safeToRetry')
    except subprocess.CalledProcessError:
        pass
    results.append({'case': 'foreign key and retry-state constraints', 'pass': True})
    sql('''INSERT INTO "GenerationChannelSnapshot" (revision,"keyId",ciphertext) VALUES ('%s','test-key','encrypted-fixture-2') ON CONFLICT (revision) DO NOTHING;''' % revision)
    assert sql('''SELECT ciphertext FROM "GenerationChannelSnapshot" WHERE revision='%s';''' % revision) == 'encrypted-fixture-1'
    sql('''UPDATE "GenerationChannelSnapshot" SET "revokedAt"=CURRENT_TIMESTAMP WHERE revision='%s';''' % revision)
    results.append({'case':'channel insert preserves immutable winner', 'pass':True})
    sql('''INSERT INTO "GeneratedVideo" VALUES ('video-fixture');
INSERT INTO "VideoChannelPin" ("videoId",revision) VALUES ('video-fixture','%s');''' % revision)
    try:
        sql('''DELETE FROM "GenerationChannelSnapshot" WHERE revision='%s';''' % revision)
        raise AssertionError('Referenced channel snapshot must not be deleted')
    except subprocess.CalledProcessError:
        pass
    sql('DELETE FROM "GeneratedVideo" WHERE id=\'video-fixture\';')
    assert sql('SELECT count(*) FROM "VideoChannelPin";')=='0'
    try:
        sql('''BEGIN; INSERT INTO "GeneratedVideo" VALUES ('rollback-video');
INSERT INTO "VideoChannelPin" ("videoId",revision) VALUES ('rollback-video','%s'); COMMIT;''' % ('b'*64))
        raise AssertionError('Missing snapshot must roll back video insertion')
    except subprocess.CalledProcessError:
        pass
    assert sql('SELECT count(*) FROM "GeneratedVideo" WHERE id=\'rollback-video\';')=='0'
    results.append({'case':'video pin FK, deletion and transaction rollback','pass':True})
    command(['docker','restart',name])
    for _ in range(40):
        if subprocess.run(['docker','exec',name,'pg_isready','-U','postgres','-d','offline'],capture_output=True).returncode==0:
            break
        time.sleep(.5)
    assert sql('SELECT state FROM "PaidImageDispatch" WHERE "taskId"=\'race\';') == 'sending'
    assert sql(claim) == '0'
    assert sql('''SELECT "revokedAt" IS NOT NULL FROM "GenerationChannelSnapshot" WHERE revision='%s';''' % revision) == 't'
    results.append({'case':'channel revocation survives database restart','pass':True})
    results.append({'case': 'database restart preserves sending and denies replay', 'pass': True})
    # Actual PostgreSQL SSI capacity race. Every contender reads before writing;
    # serialization failures retry the entire transaction with a fresh snapshot.
    sql('''CREATE TABLE admission_fixture(id TEXT PRIMARY KEY,status TEXT NOT NULL);
CREATE TABLE quota_fixture(id TEXT PRIMARY KEY, count INTEGER NOT NULL); INSERT INTO quota_fixture VALUES ('day',0);''')
    def admit(index):
        for retry in range(20):
            try:
                sql('''BEGIN ISOLATION LEVEL SERIALIZABLE;
DO $$ DECLARE used INTEGER; BEGIN
 SELECT count(*) INTO used FROM (SELECT id FROM admission_fixture WHERE status IN ('pending','running','needs_review') LIMIT 2) q;
 IF used>=2 THEN RAISE EXCEPTION 'capacity exhausted' USING ERRCODE='P0001'; END IF;
 PERFORM pg_sleep(0.02);
 UPDATE quota_fixture SET count=count+1 WHERE id='day';
 INSERT INTO admission_fixture VALUES ('task-%s','pending');
END $$; COMMIT;''' % index)
                return 'accepted'
            except subprocess.CalledProcessError as error:
                if 'capacity exhausted' in error.stderr:
                    return 'full'
                if 'could not serialize' not in error.stderr:
                    raise
                time.sleep(0.02*(retry+1))
        raise AssertionError('Serialization retry budget exceeded')
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        admissions=list(pool.map(admit,range(6)))
    assert admissions.count('accepted')==2 and admissions.count('full')==4,admissions
    assert sql('SELECT count FROM quota_fixture;')=='2'
    assert sql('SELECT count(*) FROM admission_fixture;')=='2'
    results.append({'case':'serializable image capacity and quota race','accepted':2,'refused':4,'quota':2})
    report={'passed':True,'scope':'SQL store semantics only; no production worker integration','results':results,'network':'none','productionVolumes':False}
    (root/'postgres-dispatch-results.json').write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps(report))
finally:
    subprocess.run(['docker','rm','-f','-v',name],capture_output=True)
    subprocess.run(['docker','volume','rm',volume],capture_output=True)
