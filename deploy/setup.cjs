'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  randomBytes
} = require('node:crypto');
const {
  validateManifest,
  validateInstallPath,
  requireThat
} = require('./updater/contract.cjs');
function writeInstallation({
  destination,
  installDirectory,
  repository = 'lc020425-lang/ai-drawing-platform',
  manifest,
  changeOwner = true
}) {
  validateInstallPath(installDirectory);
  const imageRepository = 'ghcr.io/' + repository;
  const release = validateManifest(manifest, imageRepository);
  requireThat(!!release.updaterImage, 'UPDATER_IMAGE_REQUIRED', '首次安装必须有固定摘要的独立更新器镜像');
  const parent = fs.realpathSync(path.dirname(destination));
  requireThat(path.resolve(parent, path.basename(destination)) === path.resolve(destination), 'INVALID_PATH', '安装路径的父目录不能经符号链接转向');
  requireThat(!fs.existsSync(destination), 'EXISTING_INSTALL', '目标目录已存在；拒绝覆盖环境、数据库或备份');
  let ancestor = parent;
  while (true) {
    requireThat(!fs.existsSync(path.join(ancestor, '.git')), 'REPOSITORY_INSTALL', '真实部署数据不能建立在 Git 仓库内');
    const next = path.dirname(ancestor);
    if (next === ancestor) break;
    ancestor = next;
  }
  fs.mkdirSync(destination, {
    mode: 0o750
  });
  // These are newly created paths only. Enforce the intended access even when
  // root's umask is 077; the app must traverse control and the updater must read
  // the shared token through GID 1000 without DAC_OVERRIDE.
  fs.chmodSync(destination, 0o750);
  const mkdir = (name, mode) => {
    const directory = path.join(destination, name);
    fs.mkdirSync(directory, { mode });
    fs.chmodSync(directory, mode);
  };
  mkdir('secrets', 0o700);
  mkdir('secrets/registry', 0o700);
  mkdir('control', 0o755);
  mkdir('data', 0o700);
  for (const name of ['uploads', 'videos', 'logs', 'backups']) mkdir('data/' + name, 0o700);
  const put = (name, value, mode = 0o600) => {
    const file = path.join(destination, name);
    fs.writeFileSync(file, value, { flag: 'wx', mode });
    fs.chmodSync(file, mode);
  };
  put('compose.yaml', fs.readFileSync(path.join(__dirname, 'compose.release.yaml'), 'utf8'), 0o644);
  const project = 'aip-' + randomBytes(6).toString('hex');
  put('install.env', ['INSTALL_DIR=' + installDirectory, 'COMPOSE_PROJECT_NAME=' + project, 'APP_IMAGE=' + release.image, 'UPDATER_IMAGE=' + release.updaterImage, 'IMAGE_REPOSITORY=' + imageRepository, 'GITHUB_REPOSITORY=' + repository, 'APP_PORT=3001', 'PUBLIC_APP_URL=', ''].join('\n'));
  put('secrets/app.env', ['JWT_SECRET=' + randomBytes(32).toString('hex'), 'API_CONFIG_ENCRYPTION_KEY=' + randomBytes(32).toString('hex'), 'ADMIN_USERNAME=admin', 'ADMIN_PASSWORD=' + randomBytes(30).toString('base64url'), ''].join('\n'));
  put('secrets/update-token', randomBytes(32).toString('hex') + '\n', 0o440);
  put('secrets/github-token', '');
  put('secrets/registry/config.json', '{}\n');
  put('control/current.json', JSON.stringify({
    format: 1,
    current: release,
    schemaFingerprint: release.schemaFingerprint,
    dataEpoch: release.dataEpoch,
    needsRecovery: false
  }, null, 2) + '\n');
  put('control/image.override.json', JSON.stringify({
    services: {
      app: {
        image: release.image
      }
    }
  }, null, 2) + '\n');
  if (changeOwner && process.platform === 'linux' && process.getuid() === 0) {
    // Transfer children before their owner-only parent; no DAC_OVERRIDE is required.
    for (const name of ['data/uploads', 'data/videos', 'data/logs', 'data/backups', 'data', 'secrets/update-token']) fs.chownSync(path.join(destination, name), 1000, 1000);
  }
  put('README.txt', 'Generated private installation. Never commit this directory. Preserve secrets/app.env and data across releases. Use BOTH compose.yaml and control/image.override.json on every Compose app command. Registry and GitHub tokens must be filled privately. No Docker command was run.\n', 0o600);
  return {
    directory: destination,
    project,
    version: release.version,
    secretFiles: ['secrets/app.env', 'secrets/update-token', 'secrets/github-token', 'secrets/registry/config.json']
  };
}
function main(args) {
  requireThat(process.platform === 'linux', 'LINUX_REQUIRED', '此安装命令只在已安装 Docker Engine + Compose 的 Linux 服务器执行；Windows 继续使用本地开发脚本');
  requireThat(process.getuid() === 0, 'OWNER_REQUIRED', '安装准备必须以 root 执行，以保留更新器私有文件所有权并设置应用 UID/GID 1000 的数据和令牌权限');
  requireThat(args.length === 4 || args.length === 6);
  const values = {};
  for (let i = 0; i < args.length; i += 2) {
    requireThat(['--directory', '--manifest', '--repository'].includes(args[i]) && !values[args[i]] && args[i + 1]);
    values[args[i]] = args[i + 1];
  }
  requireThat(values['--directory'] && values['--manifest']);
  const manifest = JSON.parse(fs.readFileSync(path.resolve(values['--manifest']), 'utf8'));
  const result = writeInstallation({
    destination: values['--directory'],
    installDirectory: values['--directory'],
    repository: values['--repository'],
    manifest
  });
  console.log('已创建全新独立部署目录：' + result.directory + '；项目名：' + result.project + '。秘密仅写入私有文件，未启动、推送或连接任何服务。');
}
if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch {
    console.error('安装准备未完成。请核对 Linux、全新绝对路径和发布清单；已有文件不会被覆盖，任何部分创建目录会保留供核查。');
    process.exitCode = 1;
  }
}
module.exports = {
  writeInstallation,
  main
};
