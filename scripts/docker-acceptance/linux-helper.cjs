'use strict';

// Executed only in a disposable helper, with one run-owned data volume mounted.
const fs = require('node:fs');
const path = require('node:path');
const {
  execFileSync
} = require('node:child_process');
function main() {
  const c = JSON.parse(fs.readFileSync('/fixture/config.json', 'utf8'));
  if (!/^aip-accept-\d{8}-[a-f0-9]{12}$/.test(c.runId) || c.volumeRoot !== '/var/lib/docker/volumes/' + c.runId + '-data/_data' || c.directory !== c.volumeRoot + '/install') throw Error('Wrong fixture scope');
  const command = process.argv[2];
  if (command === 'install') {
    if (fs.existsSync(c.directory)) throw Error('Existing installation refused');
    const {
      writeInstallation
    } = require('/installer/setup.cjs');
    const result = writeInstallation({
      destination: c.directory,
      installDirectory: c.directory,
      repository: 'acceptance/local-fixture',
      manifest: c.releases[0]
    });
    fs.copyFileSync('/fixture/compose.json', c.directory + '/compose.yaml');
    const fixtureDir = c.directory + '/fixtures';
    fs.mkdirSync(fixtureDir, {
      mode: 0o700
    });
    for (const file of ['config.json', 'controller.cjs', 'network-guard.cjs']) fs.copyFileSync('/fixture/' + file, fixtureDir + '/' + file);
    fs.chmodSync(fixtureDir + '/network-guard.cjs', 0o644);
    const env = fs.readFileSync(c.directory + '/install.env', 'utf8').replace(/^COMPOSE_PROJECT_NAME=.*$/m, 'COMPOSE_PROJECT_NAME=' + c.project).replace(/^APP_IMAGE=.*$/m, 'APP_IMAGE=' + c.images[c.releases[0].image]).replace(/^UPDATER_IMAGE=.*$/m, 'UPDATER_IMAGE=' + c.images[c.releases[0].updaterImage]).replace(/^APP_PORT=.*$/m, 'APP_PORT=' + c.appPort);
    fs.writeFileSync(c.directory + '/install.env', env, {
      mode: 0o600
    });
    fs.writeFileSync(c.directory + '/control/image.override.json', JSON.stringify({
      services: {
        app: {
          image: c.images[c.releases[0].image]
        }
      }
    }), {
      mode: 0o600
    });
    fs.writeFileSync(c.directory + '/control/fixture-selection.json', JSON.stringify({
      version: '0.0.2'
    }), {
      mode: 0o600
    });
    console.log(JSON.stringify({
      installed: true,
      project: c.project,
      initialVersion: result.version
    }));
    return;
  }
  if (command === 'refresh-test-code') {
    for (const file of ['controller.cjs', 'network-guard.cjs']) {
      fs.copyFileSync('/fixture/' + file, c.directory + '/fixtures/' + file);
      fs.chmodSync(c.directory + '/fixtures/' + file, 0o644);
    }
    return;
  }
  if (command === 'select') {
    const version = process.argv[3];
    if (!c.releases.some(x => x.version === version)) throw Error('Unknown fixture');
    fs.writeFileSync(c.directory + '/control/fixture-selection.json', JSON.stringify({
      version
    }), {
      mode: 0o600
    });
    return;
  }
  if (command === 'credentials') {
    const env = fs.readFileSync(c.directory + '/secrets/app.env', 'utf8');
    const value = name => env.split('\n').find(line => line.startsWith(name + '=')).slice(name.length + 1);
    process.stdout.write(JSON.stringify({
      username: value('ADMIN_USERNAME'),
      password: value('ADMIN_PASSWORD')
    }));
    return;
  }
  if (command === 'up') {
    execFileSync('/usr/local/bin/docker', ['compose', '--project-name', c.project, '--project-directory', c.directory, '--env-file', c.directory + '/install.env', '-f', c.directory + '/compose.yaml', '-f', c.directory + '/control/image.override.json', 'up', '-d', '--no-deps', '--pull', 'never', 'app', 'updater'], {
      env: {
        PATH: '/usr/local/bin:/usr/bin:/bin',
        HOME: '/tmp',
        DOCKER_HOST: 'unix:///var/run/docker.sock',
        DOCKER_CONFIG: c.directory + '/secrets/registry'
      },
      stdio: 'inherit',
      timeout: 120000
    });
    return;
  }
  if (command === 'evidence-data') {
    process.stdout.write(JSON.stringify({
      backups: fs.readdirSync(c.directory + '/data/backups')
    }));
    return;
  }
  if (command === 'evidence') {
    const stat = f => {
      const s = fs.statSync(c.directory + '/' + f);
      return {
        uid: s.uid,
        gid: s.gid,
        mode: (s.mode & 0o777).toString(8)
      };
    };
    const state = JSON.parse(fs.readFileSync(c.directory + '/control/current.json', 'utf8'));
    process.stdout.write(JSON.stringify({
      permissions: {
        token: stat('secrets/update-token'),
        journal: stat('control/current.json'),
        data: stat('data')
      },
      maintenance: fs.existsSync(c.directory + '/control/maintenance.lock'),
      current: state.current,
      previous: state.previous,
      operation: state.operation,
      commands: fs.existsSync(c.directory + '/control/fixture-commands.jsonl') ? fs.readFileSync(c.directory + '/control/fixture-commands.jsonl', 'utf8').split('\n').filter(Boolean).map(JSON.parse) : []
    }));
    return;
  }
  throw Error('Unknown fixture helper operation');
}
if (require.main === module) {
  try {
    main();
  } catch {
    console.error('Isolated helper failed; secrets suppressed');
    process.exitCode = 1;
  }
}
