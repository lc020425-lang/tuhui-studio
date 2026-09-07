'use strict';

const {
  execFile
} = require('node:child_process');
const {
  promisify
} = require('node:util');
const exec = promisify(execFile);
const {
  requireThat,
  validateInstallPath,
  validateRepository
} = require('./contract.cjs');
async function runDocker(args, timeout = 600000) {
  try {
    const result = await exec('/usr/local/bin/docker', args, {
      shell: false,
      timeout,
      maxBuffer: 1024 * 1024,
      encoding: 'utf8',
      env: {
        PATH: '/usr/local/bin:/usr/bin:/bin',
        HOME: '/tmp',
        DOCKER_HOST: 'unix:///var/run/docker.sock',
        DOCKER_CONFIG: '/run/registry',
        COMPOSE_INTERACTIVE_NO_CLI: '1'
      }
    });
    return result.stdout;
  } catch {
    requireThat(false, 'DOCKER_FAILED', '本项目 Docker 操作未完成；底层输出只在服务器侧诊断，不返回凭证或命令输出', 503);
  }
}
function createCommands({
  directory,
  project,
  imageRepository,
  writeImage = () => {}
}, run = runDocker) {
  validateInstallPath(directory);
  validateRepository(imageRepository);
  requireThat(/^[a-z][a-z0-9-]{3,48}$/.test(project));
  const compose = ['compose', '--project-name', project, '--project-directory', directory, '--env-file', directory + '/install.env', '-f', directory + '/compose.yaml', '-f', directory + '/control/image.override.json'];
  const validImage = image => requireThat(typeof image === 'string' && image.startsWith(imageRepository + '@sha256:') && /^[a-f0-9]{64}$/.test(image.slice(imageRepository.length + 8)));
  const validId = id => requireThat(typeof id === 'string' && /^[a-f0-9]{32}$/.test(id));
  const sandbox = (image, id, purpose) => ['run', '--rm', '--name', project + '-' + purpose + '-' + id, '--label', 'com.ai-drawing.update.project=' + project, '--network', 'none', '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--tmpfs', '/data:rw,nosuid,nodev,size=16m,uid=1000,gid=1000', '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m,uid=1000,gid=1000', '--entrypoint', 'node'];
  return {
    async pull({
      image
    }) {
      validImage(image);
      await run(['pull', image]);
    },
    async verify(target, id) {
      validImage(target.image);
      validId(id);
      const output = await run([...sandbox(target.image, id, 'verify'), target.image, '-e', "process.stdout.write(require('fs').readFileSync('/app/release.json','utf8'))"], 60000);
      let meta;
      try {
        meta = JSON.parse(output);
      } catch {
        requireThat(false, 'IMAGE_MISMATCH', '镜像缺少有效版本元数据', 503);
      }
      requireThat(['version', 'revision', 'builtAt', 'schemaFingerprint', 'dataEpoch'].every(k => meta[k] === target[k]), 'IMAGE_MISMATCH', '镜像版本元数据与发布清单不一致', 503);
    },
    async backup(id, source) {
      validId(id);
      validImage(source.image);
      const flags = sandbox(source.image, id, 'snapshot');
      const index = flags.indexOf('/data:rw,nosuid,nodev,size=16m,uid=1000,gid=1000');
      flags.splice(index - 1, 2);
      flags[flags.length - 1] = 'python3';
      await run([...flags, '--user', '1000:1000', '--mount', 'type=bind,src=' + directory + '/data,dst=/data', source.image, '/app/ops/sqlite-snapshot.py', id], 180000);
    },
    async preflight({
      image
    }, id, kind) {
      validImage(image);
      validId(id);
      requireThat(kind === 'upgrade' || kind === 'rollback');
      await run([...sandbox(image, id, 'preflight'), '--mount', 'type=bind,src=' + directory + '/data/backups/' + id + ',dst=/snapshot,readonly', image, '/app/ops/migration-preflight.cjs', kind], 180000);
    },
    async replace({
      image
    }, id) {
      validImage(image);
      validId(id);
      await writeImage(image);
      await run([...compose, 'up', '-d', '--no-deps', '--pull', 'never', '--force-recreate', 'app'], 180000);
    },
    async assertSingleUpdater() {
      const value = await run(['ps', '--filter', 'label=com.docker.compose.project=' + project, '--filter', 'label=com.docker.compose.service=updater', '--format', '{{.ID}}'], 10000);
      requireThat(value.trim().split(/\s+/).filter(Boolean).length === 1, 'MULTIPLE_UPDATERS', '必须且只能运行一个本项目更新器', 503);
      const app = await run(['ps', '-a', '--filter', 'label=com.docker.compose.project=' + project, '--filter', 'label=com.docker.compose.service=app', '--format', '{{.ID}}'], 10000);
      requireThat(app.trim().split(/\s+/).filter(Boolean).length === 1, 'MULTIPLE_APPS', '自动升级只支持本项目单应用实例', 503);
    },
    async appStopped() {
      const value = await run(['ps', '-a', '--filter', 'label=com.docker.compose.project=' + project, '--filter', 'label=com.docker.compose.service=app', '--format', '{{.State}}'], 10000);
      const states = value.trim().split(/\s+/).filter(Boolean);
      return states.length === 1 && ['exited', 'dead', 'created'].includes(states[0]);
    }
  };
}
module.exports = {
  createCommands,
  runDocker
};
