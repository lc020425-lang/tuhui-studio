'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const {
  docker,
  loadRun,
  saveRun,
  environment,
  root
} = require('./host.cjs');
const cp = require('node:child_process');
const {
  readMigrationInventory
} = require('../release/schema-fingerprint.cjs');
const label = run => 'com.ai-drawing.acceptance=' + run.id;
async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}
function helper(run, command, args = [], {
  capture = false
} = {}) {
  const config = JSON.parse(fs.readFileSync(path.join(run.directory, 'fixtures/config.json'), 'utf8'));
  return docker(run, ['run', '--rm', '--name', run.id + '-helper-' + crypto.randomBytes(4).toString('hex'), '--label', label(run), '--network', 'none', '--cap-drop', 'ALL', ...(command === 'install' ? ['--cap-add', 'CHOWN'] : []), '--user', command === 'evidence-data' ? '1000:1000' : '0:1000', '--mount', 'type=volume,src=' + run.dataVolume + ',dst=' + run.volumeRoot, '--mount', 'type=bind,src=' + path.join(run.directory, 'fixtures') + ',dst=/fixture,readonly', ...(command === 'up' ? ['--mount', 'type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock'] : []), '--entrypoint', 'node', run.images.updater, '/fixture/linux-helper.cjs', command, ...args], {
    timeout: 180000,
    ...(!capture ? {
      log: 'helper-' + command + '.log'
    } : {})
  });
}
function pushLocal(run, image, repo, tag) {
  if (!/^127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(run.registry) || !['app', 'updater'].includes(repo)) throw Error('Not a local fixture registry');
  const labels = JSON.parse(docker(run, ['image', 'inspect', image, '--format', '{{json .Config.Labels}}']));
  if (labels?.['com.ai-drawing.acceptance'] !== run.id) throw Error('Refused publication of non-fixture image');
  const alias = run.registry + '/' + repo + ':' + tag;
  docker(run, ['tag', image, alias]);
  docker(run, ['push', alias], {
    timeout: 300000,
    log: 'push-local-' + repo + '-' + tag + '.log'
  });
  const digests = JSON.parse(docker(run, ['image', 'inspect', alias, '--format', '{{json .RepoDigests}}']));
  const pinned = digests.find(x => x.startsWith(run.registry + '/' + repo + '@sha256:'));
  if (!pinned) throw Error('Local registry did not provide digest');
  return pinned;
}
function metadata(run, image) {
  return JSON.parse(docker(run, ['run', '--rm', '--label', label(run), '--network', 'none', '--tmpfs', '/data:rw,nosuid,nodev,size=16m,uid=1000,gid=1000', '--entrypoint', 'node', image, '-e', "process.stdout.write(require('fs').readFileSync('/app/release.json','utf8'))"]));
}
async function provision(run, resume = false) {
  if (!run.images?.updater) throw Error('Both fixture builds must finish first');
  if (run.provisionStarted && !resume) throw Error('Provision was already attempted; inspect the receipt rather than overwrite data');
  if (!resume) {
    run.provisionStarted = true;
    run.registryPort = await freePort();
    run.appPort = await freePort();
    while (run.appPort === run.registryPort || [3001, 5173].includes(run.appPort)) run.appPort = await freePort();
    run.registry = '127.0.0.1:' + run.registryPort;
    run.registryContainer = run.id + '-registry';
    run.registryNetwork = run.id + '-registry-net';
    run.registryVolume = run.id + '-registry-data';
    run.dataVolume = run.id + '-data';
    run.project = run.id;
    saveRun(run);
    const volumes = docker(run, ['volume', 'ls', '--format', '{{.Name}}']).split(/\r?\n/);
    const names = docker(run, ['ps', '-a', '--format', '{{.Names}}']).split(/\r?\n/);
    const networks = docker(run, ['network', 'ls', '--format', '{{.Name}}']).split(/\r?\n/);
    if (volumes.includes(run.dataVolume) || volumes.includes(run.registryVolume) || names.includes(run.registryContainer) || networks.includes(run.registryNetwork)) throw Error('Refused pre-existing resource name; no adoption or overwrite allowed');
    console.log('Creating only labeled fresh acceptance resources...');
    docker(run, ['pull', 'public.ecr.aws/docker/library/registry:2'], {
      timeout: 300000,
      log: 'pull-registry.log'
    });
    docker(run, ['network', 'create', '--label', label(run), run.registryNetwork]);
    docker(run, ['volume', 'create', '--label', label(run), run.registryVolume]);
    docker(run, ['volume', 'create', '--label', label(run), run.dataVolume]);
    run.volumeRoot = docker(run, ['volume', 'inspect', run.dataVolume, '--format', '{{.Mountpoint}}']);
    if (run.volumeRoot !== '/var/lib/docker/volumes/' + run.dataVolume + '/_data') throw Error('Unexpected Docker volume path, no host-root fallback allowed');
    run.installDirectory = run.volumeRoot + '/install';
    saveRun(run);
    docker(run, ['run', '-d', '--name', run.registryContainer, '--label', label(run), '--restart', 'no', '--network', run.registryNetwork, '-p', '127.0.0.1:' + run.registryPort + ':5000', '--mount', 'type=volume,src=' + run.registryVolume + ',dst=/var/lib/registry', 'public.ecr.aws/docker/library/registry:2']);
  } else {
    if (!run.provisionStarted || run.provisioned || run.releases) throw Error('Not a resumable pre-install registry stage');
    const info = JSON.parse(docker(run, ['inspect', run.registryContainer, '--format', '{"Id":{{json .Id}},"Config":{"Labels":{{json .Config.Labels}}}}']));
    require('./safety.cjs').assertOwnedContainer(info, run.id, run.baseline.map(x => x.Id));
    for (const name of [run.dataVolume, run.registryVolume]) {
      const vol = JSON.parse(docker(run, ['volume', 'inspect', name, '--format', '{{json .}}']));
      if (vol.Labels?.['com.ai-drawing.acceptance'] !== run.id) throw Error('Refused volume not owned by this run');
    }
    docker(run, ['run', '--rm', '--network', 'none', '--label', label(run), '--cap-drop', 'ALL', '--user', '0:1000', '--mount', 'type=volume,src=' + run.dataVolume + ',dst=/check,readonly', '--entrypoint', 'node', run.images.updater, '-e', "if(require('fs').readdirSync('/check').length)process.exit(2)"]);
    const edge = run.id + '-registry-edge';
    if (docker(run, ['network', 'ls', '--format', '{{.Name}}']).split(/\r?\n/).includes(edge)) throw Error('Edge network already exists; inspect before retrying');
    docker(run, ['network', 'create', '--label', label(run), edge]);
    docker(run, ['network', 'connect', edge, run.registryContainer]);
    docker(run, ['restart', run.registryContainer]);
    run.registryEdge = edge;
    saveRun(run);
  }
  const deadline = Date.now() + 30000;
  let registryReady = false;
  while (Date.now() < deadline) {
    try {
      const response = await fetch('http://' + run.registry + '/v2/', {
        signal: AbortSignal.timeout(1500)
      });
      if (response.ok) {
        registryReady = true;
        break;
      }
    } catch {}
    await new Promise(r => setTimeout(r, 500));
  }
  if (!registryReady) throw Error('Fixture registry failed its local health check');
  console.log('Publishing fixtures only to the loopback registry...');
  const firstPinned = pushLocal(run, run.images.first, 'app', '1'),
    updaterPinned = pushLocal(run, run.images.updater, 'updater', '1');
  run.localImages = {
    first: firstPinned,
    updater: updaterPinned
  };
  const firstMeta = metadata(run, run.images.first);
  if (firstMeta.revision !== run.fixtureRevision || firstMeta.version !== '0.0.1') throw Error('App is not the expected fixture build');
  const releases = [];
  const imageMap = {};
  const wrap = (meta, pinned) => {
    const image = 'ghcr.io/acceptance/local-fixture@sha256:' + pinned.slice(-64);
    const updaterImage = 'ghcr.io/acceptance/local-fixture-updater@sha256:' + updaterPinned.slice(-64);
    imageMap[image] = pinned;
    imageMap[updaterImage] = updaterPinned;
    return {
      format: 1,
      ...meta,
      image,
      updaterImage
    };
  };
  releases.push(wrap(firstMeta, firstPinned));
  for (const number of [2, 3, 4]) {
    const dir = path.join(run.directory, 'variant-' + number);
    fs.mkdirSync(dir);
    const meta = {
      ...firstMeta,
      version: '0.0.' + number
    };
    let suffix = '';
    if (number === 3) {
      const fault = "const m=require('/app/backend/dist/app');const app=m.default;const layer=app._router.stack.find(x=>x.route?.path==='/api/health');if(!layer)throw Error('Missing fixture health route');for(const route of layer.route.stack)route.handle=(_req,res)=>res.status(503).json({status:'fixture-unhealthy'});const server=require('/app/backend/dist/server');server.bootstrap().then(()=>{process.on('SIGTERM',()=>void server.shutdown('SIGTERM'));process.on('SIGINT',()=>void server.shutdown('SIGINT'));}).catch(()=>{process.exitCode=1});";
      fs.writeFileSync(path.join(dir, 'fault.cjs'), fault);
      suffix += 'COPY fault.cjs /app/acceptance-fault.cjs\nCMD ["node", "/app/acceptance-fault.cjs"]\n';
    }
    if (number === 4) {
      const name = '20990101000000_acceptance_only',
        sql = 'CREATE TABLE "AcceptanceMigrationProof" ("id" INTEGER NOT NULL PRIMARY KEY);\n';
      fs.writeFileSync(path.join(dir, 'migration.sql'), sql);
      const inventory = [...readMigrationInventory(path.join(run.directory, 'context/backend/prisma/migrations')), {
        name,
        checksum: crypto.createHash('sha256').update(sql).digest('hex')
      }].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      meta.schemaFingerprint = crypto.createHash('sha256').update(JSON.stringify(inventory)).digest('hex');
      suffix += 'COPY migration.sql /app/backend/prisma/migrations/' + name + '/migration.sql\n';
    }
    fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify(meta));
    fs.writeFileSync(path.join(dir, 'acceptance-version.txt'), 'fixture-0.0.' + number);
    fs.writeFileSync(path.join(dir, 'Dockerfile'), 'FROM ' + firstPinned + '\nCOPY release.json /app/release.json\nCOPY acceptance-version.txt /app/frontend/dist/acceptance-version.txt\n' + suffix);
    const tag = run.id + ':app-' + number;
    docker(run, ['build', '--progress=plain', '--label', label(run), '-t', tag, dir], {
      timeout: 300000,
      log: 'build-variant-' + number + '.log'
    });
    const pinned = pushLocal(run, tag, 'app', String(number));
    run.localImages['v' + number] = pinned;
    releases.push(wrap(meta, pinned));
  }
  run.releases = releases;
  saveRun(run);
  const fixtures = path.join(run.directory, 'fixtures');
  fs.mkdirSync(fixtures);
  const config = {
    runId: run.id,
    project: run.project,
    directory: run.installDirectory,
    volumeRoot: run.volumeRoot,
    registry: run.registry,
    appPort: run.appPort,
    images: imageMap,
    releases
  };
  fs.writeFileSync(path.join(fixtures, 'config.json'), JSON.stringify(config, null, 2));
  for (const name of ['controller.cjs', 'linux-helper.cjs', 'network-guard.cjs']) fs.copyFileSync(path.join(__dirname, name), path.join(fixtures, name));
  const composeEnv = {
    ...environment(run),
    INSTALL_DIR: run.installDirectory,
    COMPOSE_PROJECT_NAME: run.project,
    APP_IMAGE: firstPinned,
    UPDATER_IMAGE: updaterPinned,
    IMAGE_REPOSITORY: 'ghcr.io/acceptance/local-fixture',
    GITHUB_REPOSITORY: 'acceptance/local-fixture',
    APP_PORT: String(run.appPort),
    PUBLIC_APP_URL: ''
  };
  const result = cp.spawnSync('docker', ['compose', '--project-name', run.project, '-f', path.join(root, 'deploy/compose.release.yaml'), 'config', '--no-env-resolution', '--no-path-resolution', '--format', 'json'], {
    env: composeEnv,
    encoding: 'utf8',
    timeout: 15000
  });
  if (result.status !== 0) throw Error('Fixture Compose rendering failed');
  const compose = JSON.parse(result.stdout);
  for (const service of ['app', 'updater']) {
    compose.services[service].labels = {
      ...(compose.services[service].labels || {}),
      'com.ai-drawing.acceptance': run.id
    };
    compose.services[service].environment.NODE_OPTIONS = '--require=/acceptance-network-guard.cjs';
    compose.services[service].environment.CHECKPOINT_DISABLE = '1';
    compose.services[service].volumes.push({
      type: 'bind',
      source: run.installDirectory + '/fixtures/network-guard.cjs',
      target: '/acceptance-network-guard.cjs',
      read_only: true,
      bind: {
        create_host_path: false
      }
    });
  }
  compose.services.updater.command = ['node', '/test-fixtures/controller.cjs'];
  compose.services.updater.environment.UPDATE_ACCEPTANCE_FIXTURE = run.id;
  compose.services.updater.volumes.push({
    type: 'bind',
    source: run.installDirectory + '/fixtures',
    target: '/test-fixtures',
    read_only: true,
    bind: {
      create_host_path: false
    }
  });
  for (const network of Object.values(compose.networks)) network.labels = {
    ...(network.labels || {}),
    'com.ai-drawing.acceptance': run.id
  };
  fs.writeFileSync(path.join(fixtures, 'compose.json'), JSON.stringify(compose, null, 2));
  helper(run, 'install');
  helper(run, 'up');
  run.provisioned = true;
  saveRun(run);
  console.log('Fresh isolated Compose started on http://127.0.0.1:' + run.appPort + '; credentials not displayed.');
}
if (require.main === module) {
  provision(loadRun(process.argv[2]), process.argv[3] === 'resume-registry').catch(e => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
module.exports = {
  provision,
  helper,
  pushLocal,
  metadata
};
