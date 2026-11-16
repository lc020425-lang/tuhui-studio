#!/usr/bin/env python3
"""Apply the committed Prisma migration history to a disposable, networkless
PostgreSQL over a unix socket, then prove the protection invariants.
No production database, values, network, or paid provider call is used.
"""
import json
import os
import shutil
import sys
import subprocess
import tempfile
import time
import uuid
from pathlib import Path

root = Path(__file__).resolve().parents[2]
backend = root / 'backend'
name = 'draw-offline-migration-' + uuid.uuid4().hex[:10]
# Only the child is mounted. The 0700 host parent stays owned by the test
# user even when the Postgres entrypoint changes its socket directory mode.
socket_root = tempfile.mkdtemp(prefix='draw-offline-pg-', dir='/tmp')
socket_dir = os.path.join(socket_root, 'socket')
results = []
password = uuid.uuid4().hex

def run(args, **kwargs):
    done = subprocess.run(args, capture_output=True, text=True, **kwargs)
    if done.returncode != 0:
        raise RuntimeError((done.stderr.strip() or 'command failed') + '\nSQL: ' + last_sql[0])
    return done

last_sql = ['']
def psql(text):
    last_sql[0] = text.strip().splitlines()[0][:200]
    return run(['docker', 'exec', '-i', name, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '/var/run/postgresql', '-U', 'postgres', '-d', 'offline'], input=text).stdout.strip()

def psql_fails(text):
    try:
        psql(text)
    except (subprocess.CalledProcessError, RuntimeError):
        return True
    return False

try:
    os.mkdir(socket_dir, mode=0o755)
    run(['docker', 'run', '-d', '--name', name, '--network', 'none', '--memory', '384m', '--cpus', '0.5',
         '--pids-limit', '64', '--mount', 'type=bind,src=' + socket_dir + ',dst=/var/run/postgresql',
         '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
         '-e', 'POSTGRES_DB=offline', 'postgres:16-alpine',
         '-c', 'listen_addresses=',
         '-c', 'shared_buffers=32MB', '-c', 'max_connections=24'])
    for _ in range(120):
        initialized = 'PostgreSQL init process complete' in subprocess.run(['docker','logs',name],capture_output=True,text=True).stdout
        if initialized and os.path.exists(os.path.join(socket_dir, '.s.PGSQL.5432')):
            try:
                psql('SELECT 1')
                break
            except (subprocess.CalledProcessError, RuntimeError):
                pass
        time.sleep(.5)
    else:
        raise RuntimeError('isolated PG readiness timed out')

    url = f'postgresql://postgres@localhost/offline?host={socket_dir}'
    # Seed legacy completed/accepted rows BEFORE applying the new migration;
    # verify that it adds bookkeeping without changing any business column.
    historical = backend / 'prisma/migrations'
    archive_migration = '20261114113000_video_archive_recovery'
    previous_sql = '\n'.join(p.read_text() for p in sorted(historical.glob('*/migration.sql')) if p.parent.name != archive_migration)
    psql(previous_sql)
    psql('''INSERT INTO "User" (id,username,password,"updatedAt") VALUES ('upgrade-owner','upgrade-owner','fixture',CURRENT_TIMESTAMP);
    INSERT INTO "GeneratedVideo" (id,"userId",prompt,provider,model,"videoUrl",status,"remoteTaskId","acceptanceState","updatedAt") VALUES
    ('legacy-complete','upgrade-owner','fixture','channel','video','https://fixture.invalid/original','completed','original-id','reconciled',CURRENT_TIMESTAMP),
    ('legacy-accepted','upgrade-owner','fixture','channel','video','','queued','original-id-2','accepted',CURRENT_TIMESTAMP);''')
    before = psql('SELECT row_to_json(v) FROM "GeneratedVideo" v ORDER BY id;')
    psql((historical / archive_migration / 'migration.sql').read_text())
    after = psql('''SELECT to_jsonb(v) - ARRAY['archiveSourceUrl','archiveAttempts','archiveNextAttemptAt','archiveReviewRequired','archiveErrorCode'] FROM "GeneratedVideo" v ORDER BY id;''')
    assert [json.loads(x) for x in before.splitlines()] == [json.loads(x) for x in after.splitlines()]
    assert psql('SELECT count(*) FROM "GeneratedVideo" WHERE "archiveAttempts"=0 AND NOT "archiveReviewRequired" AND "archiveSourceUrl" IS NULL;') == '2'
    results.append({'case':'archive migration preserves every legacy business column','pass':True})
    # Reset ONLY the fresh disposable DB, so Prisma also runs the full history.
    psql('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
    run([str(backend / 'node_modules/.bin/prisma'), 'migrate', 'deploy'], cwd=backend, env={**os.environ, 'DATABASE_URL': url})
    status = run([str(backend / 'node_modules/.bin/prisma'), 'migrate', 'status'], cwd=backend, env={**os.environ, 'DATABASE_URL': url}).stdout
    assert 'Database schema is up to date' in status, status
    results.append({'case': 'empty database deploys every committed migration', 'pass': True})

    applied = psql("SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name;").splitlines()
    assert '20261114090000_paid_protection_and_channel_pins' in applied, applied
    assert applied[-1] == '20261114113000_video_archive_recovery', applied
    results.append({'case': 'paid protection migration is registered and finished', 'pass': True})

    # Snapshot immutability and final revocation, as enforced by the trigger.
    revision = 'a' * 64
    psql("INSERT INTO \"GenerationChannelSnapshot\" (revision,\"keyId\",ciphertext) VALUES ('%s','v1','cipher-fixture');" % revision)
    assert psql_fails("UPDATE \"GenerationChannelSnapshot\" SET ciphertext='tampered' WHERE revision='%s';" % revision)
    psql("UPDATE \"GenerationChannelSnapshot\" SET \"revokedAt\"=CURRENT_TIMESTAMP WHERE revision='%s';" % revision)
    assert psql_fails("UPDATE \"GenerationChannelSnapshot\" SET \"revokedAt\"=NULL WHERE revision='%s';" % revision)
    assert psql_fails("INSERT INTO \"GenerationChannelSnapshot\" (revision,\"keyId\",ciphertext) VALUES ('not-hex','v1','x');")
    results.append({'case': 'snapshot ciphertext immutable and revocation final', 'pass': True})

    # Review and dispatch constraints (including evidence length and retry safety).
    psql("INSERT INTO \"GeneratedImage\" (id,prompt,provider,model,\"imageUrl\") VALUES ('task-a','p','prov','model','');")
    psql("INSERT INTO \"GeneratedImage\" (id,prompt,provider,model,\"imageUrl\") VALUES ('race','p','prov','model','');")
    assert psql_fails("INSERT INTO \"PaidImageDispatch\" (\"taskId\",\"requestHash\",\"channelRevision\",\"requestId\") VALUES ('task-a','h','%s','r1');" % ('b' * 64))
    psql("INSERT INTO \"PaidImageDispatch\" (\"taskId\",\"requestHash\",\"channelRevision\",\"requestId\") VALUES ('task-a','h','%s','r1');" % revision)
    assert psql_fails("UPDATE \"PaidImageDispatch\" SET \"safeToRetry\"=true,state='sending' WHERE \"taskId\"='task-a';")
    assert psql_fails("UPDATE \"PaidImageDispatch\" SET state='done' WHERE \"taskId\"='task-a';")
    assert psql_fails("INSERT INTO \"PaidImageReview\" (\"taskId\",\"adminId\",decision,evidence) VALUES ('task-a','admin','confirmed_no_charge','short');")
    psql("INSERT INTO \"PaidImageReview\" (\"taskId\",\"adminId\",decision,evidence) VALUES ('task-a','admin','confirmed_no_charge','upstream request absent in console');")
    assert psql_fails("DELETE FROM \"GeneratedImage\" WHERE id='task-a';")
    results.append({'case': 'dispatch and review constraints block unsafe/untraceable rows', 'pass': True})

    # Video pin: cascade with its video, but never delete a snapshot still referenced.
    psql("INSERT INTO \"User\" (id,username,password,\"updatedAt\") VALUES ('u','fixture-user','x',CURRENT_TIMESTAMP);")
    psql("INSERT INTO \"GeneratedVideo\" (id,\"userId\",prompt,provider,model,\"videoUrl\",\"updatedAt\") VALUES ('video-a','u','p','prov','model','',CURRENT_TIMESTAMP);")
    psql("INSERT INTO \"VideoChannelPin\" (\"videoId\",revision) VALUES ('video-a','%s');" % revision)
    assert psql_fails("UPDATE \"VideoChannelPin\" SET revision='%s' WHERE \"videoId\"='video-a';" % ('c' * 64))
    assert psql_fails("DELETE FROM \"GenerationChannelSnapshot\" WHERE revision='%s';" % revision)
    psql("DELETE FROM \"GeneratedVideo\" WHERE id='video-a';")
    assert psql("SELECT count(*) FROM \"VideoChannelPin\";") == '0'
    results.append({'case': 'video pin immutable and never loses its snapshot', 'pass': True})

    # Concurrent CAS still yields exactly one sender on the real migrated schema.
    import concurrent.futures
    psql("INSERT INTO \"PaidImageDispatch\" (\"taskId\",\"requestHash\",\"channelRevision\",\"requestId\") VALUES ('race','h','%s','stable');" % revision)
    claim = """WITH claimed AS (UPDATE "PaidImageDispatch" SET state='sending',version=1
WHERE "taskId"='race' AND state='prepared' AND version=0 AND "requestId"='stable'
RETURNING 1) SELECT count(*) FROM claimed;"""
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        claims = list(pool.map(lambda _: psql(claim), range(8)))
    assert claims.count('1') == 1 and claims.count('0') == 7, claims
    results.append({'case': 'eight concurrent claims on migrated schema', 'winners': 1})

    # Fresh-database parity: schema.prisma and migrations describe the same tables.
    psql('CREATE DATABASE shadow;')
    diff = run([str(backend / 'node_modules/.bin/prisma'), 'migrate', 'diff',
                '--from-migrations', 'prisma/migrations', '--to-schema-datamodel', 'prisma/schema.prisma',
                '--shadow-database-url', url.replace('/offline', '/shadow'), '--exit-code'],
               cwd=backend, env={**os.environ, 'DATABASE_URL': url})
    clean = not diff.stdout.strip() or 'No difference detected' in diff.stdout
    assert diff.returncode == 0 and clean, diff.stdout[:2000]
    results.append({'case': 'migration history matches schema.prisma (no drift)', 'pass': True})

    if '--with-video-archive' in sys.argv[1:]:
        # Unique socket-only database; parent and all fixture children must also
        # have loopback-only networking. No broker credentials/config inherited.
        with tempfile.TemporaryDirectory(prefix='draw-archive-proof-') as fixture:
            key = Path(fixture) / 'channel'; key.write_text(os.urandom(32).hex()); key.chmod(0o600)
            env = dict(PATH=os.environ['PATH'], HOME=fixture, TZ='UTC', NODE_ENV='test',
                       DOTENV_CONFIG_PATH=os.devnull, LOG_TO_FILES='false', DATABASE_URL=url+'&connection_limit=2',
                       REDIS_URL='redis://127.0.0.1:1', JWT_SECRET=uuid.uuid4().hex*2,
                       API_CONFIG_ENCRYPTION_KEY=uuid.uuid4().hex*2, MEDIA_SIGNING_KEY_FILE=str(key),
                       CHANNEL_SNAPSHOT_KEY_FILE=str(key), VIDEO_CHANNEL_PINNING='true',
                       VIDEO_CHANNEL_PINNING_SINCE='2019-01-01T00:00:00.000Z',
                       VIDEO_MANUAL_REVIEW_IDS=str(uuid.uuid4()), VIDEO_ARCHIVE_MANUAL_REVIEW_IDS=str(uuid.uuid4()),
                       VIDEO_UPLOAD_DIR=str(Path(fixture)/'videos'), RAYON_NUM_THREADS='1', UV_THREADPOOL_SIZE='1')
            # Keep production TS tree and shared runtime untouched. Use this repo's dist.
            run([str(backend/'node_modules/.bin/tsc')],cwd=backend,env=env,timeout=90)
            proof = run(['node',str(backend/'tests/integration/video-archive-postgres.cjs')],cwd=backend,env=env,timeout=80)
            record=json.loads(proof.stdout.strip().splitlines()[-1]); assert record['passed'] and record['realProviderCalls']==0
            results.append({'case':'real video archive and read-only HTTP proof',**record})

    print(json.dumps({'passed': True, 'scope': 'committed migrations on disposable PG; no production worker', 'results': results}, ensure_ascii=False))
finally:
    subprocess.run(['docker', 'rm', '-fv', name], capture_output=True)
    shutil.rmtree(socket_root, ignore_errors=True)
