'use strict';

// Resume only the observed pre-start, database-free installer failure; preserve its files.
const fs = require('node:fs');
const path = require('node:path');
const {
  docker,
  loadRun,
  saveRun,
  root
} = require('./host.cjs');
const {
  helper,
  pushLocal
} = require('./provision.cjs');
function repair(run) {
  if (!run.releases || run.provisioned || run.installerRepaired) throw Error('Not a pre-start installer repair');
  if (docker(run, ['ps', '-aq', '--filter', 'label=com.docker.compose.project=' + run.project])) throw Error('A test app/updater exists; repair refused');
  const volume = JSON.parse(docker(run, ['volume', 'inspect', run.dataVolume, '--format', '{{json .}}']));
  if (volume.Labels?.['com.ai-drawing.acceptance'] !== run.id || volume.Mountpoint !== run.volumeRoot) throw Error('Unowned volume');
  const label = 'com.ai-drawing.acceptance=' + run.id;
  docker(run, ['run', '--rm', '--label', label, '--network', 'none', '--cap-drop', 'ALL', '--user', '1000:1000', '--mount', 'type=volume,src=' + run.dataVolume + ',dst=/check,readonly', '--entrypoint', 'node', run.images.updater, '-e', "const fs=require('fs');const entries=fs.readdirSync('/check/install/data').sort();if(JSON.stringify(entries)!==JSON.stringify(['backups','logs','uploads','videos']))process.exit(2)"]);
  const fix = path.join(run.directory, 'updater-installer-fix');
  fs.mkdirSync(fix);
  fs.copyFileSync(path.join(root, 'deploy/setup.cjs'), path.join(fix, 'setup.cjs'));
  fs.writeFileSync(path.join(fix, 'Dockerfile'), 'FROM ' + run.localImages.updater + '\nCOPY setup.cjs /installer/setup.cjs\n');
  const tag = run.id + ':updater-permission-fix';
  docker(run, ['build', '--label', label, '-t', tag, fix], {
    timeout: 300000,
    log: 'build-installer-fix.log'
  });
  const pinned = pushLocal(run, tag, 'updater', 'permission-fix');
  run.images.updater = tag;
  run.localImages.updater = pinned;
  const canonical = 'ghcr.io/acceptance/local-fixture-updater@sha256:' + pinned.slice(-64);
  for (const release of run.releases) release.updaterImage = canonical;
  const dir = path.join(run.directory, 'fixtures'),
    config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')),
    compose = JSON.parse(fs.readFileSync(path.join(dir, 'compose.json'), 'utf8'));
  config.releases = run.releases;
  config.images[canonical] = pinned;
  compose.services.updater.image = pinned;
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config, null, 2));
  fs.writeFileSync(path.join(dir, 'compose.json'), JSON.stringify(compose, null, 2));
  fs.copyFileSync(path.join(__dirname, 'linux-helper.cjs'), path.join(dir, 'linux-helper.cjs'));
  saveRun(run);
  docker(run, ['run', '--rm', '--label', label, '--network', 'none', '--cap-drop', 'ALL', '--user', '0:1000', '--mount', 'type=volume,src=' + run.dataVolume + ',dst=/check', '--entrypoint', 'node', tag, '-e', "const fs=require('fs');if(fs.existsSync('/check/install-before-permission-fix'))process.exit(2);fs.renameSync('/check/install','/check/install-before-permission-fix')"]);
  run.preservedFailedInstall = run.volumeRoot + '/install-before-permission-fix';
  saveRun(run);
  helper(run, 'install');
  helper(run, 'up');
  run.installerRepaired = true;
  run.provisioned = true;
  saveRun(run);
  console.log('Fresh Linux installation succeeded after child-first ownership fix. Failed fixture preserved; no existing app data overwritten.');
  console.log('Acceptance URL: http://127.0.0.1:' + run.appPort);
}
if (require.main === module) {
  try {
    repair(loadRun(process.argv[2]));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
module.exports = {
  repair
};
