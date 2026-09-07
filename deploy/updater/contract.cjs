'use strict';

const path = require('node:path');
class UpdateError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
function requireThat(ok, code = 'INVALID_INPUT', message = '更新参数或发布文件不符合安全要求', status = 400) {
  if (!ok) throw new UpdateError(code, message, status);
}
function validateVersion(value) {
  requireThat(typeof value === 'string' && /^(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})$/.test(value));
  return value;
}
function compareVersion(a, b) {
  const x = validateVersion(a).split('.').map(Number),
    y = validateVersion(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return Math.sign(x[i] - y[i]);
  return 0;
}
function validateRepository(repo) {
  requireThat(typeof repo === 'string' && /^ghcr\.io\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9._-]{0,99}$/.test(repo));
  return repo;
}
function validateManifest(value, repo) {
  validateRepository(repo);
  requireThat(value && typeof value === 'object' && !Array.isArray(value));
  requireThat(value.format === 1);
  validateVersion(value.version);
  requireThat(Number.isSafeInteger(value.dataEpoch) && value.dataEpoch > 0);
  requireThat(typeof value.revision === 'string' && /^[a-f0-9]{40}$/.test(value.revision));
  requireThat(typeof value.schemaFingerprint === 'string' && /^[a-f0-9]{64}$/.test(value.schemaFingerprint));
  requireThat(typeof value.builtAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value.builtAt) && Number.isFinite(Date.parse(value.builtAt)));
  const digest = (image, repository) => typeof image === 'string' && image.startsWith(repository + '@sha256:') && /^[a-f0-9]{64}$/.test(image.slice(repository.length + 8));
  requireThat(digest(value.image, repo));
  requireThat(!value.updaterImage || digest(value.updaterImage, repo + '-updater'));
  return {
    format: 1,
    version: value.version,
    dataEpoch: value.dataEpoch,
    revision: value.revision,
    builtAt: value.builtAt,
    schemaFingerprint: value.schemaFingerprint,
    image: value.image,
    ...(value.updaterImage ? {
      updaterImage: value.updaterImage
    } : {})
  };
}
function validateInstallPath(value) {
  requireThat(typeof value === 'string' && /^\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)+[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(value) && path.posix.normalize(value) === value && !value.split('/').some(x => x === '.' || x === '..'), 'INVALID_PATH', '安装目录必须是至少两层的绝对 Linux 路径，且不含空格或特殊字符');
  return value;
}
function exactBody(value, keys) {
  requireThat(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(value, k)));
  return value;
}
function sameBuild(a, b) {
  return a && b && ['version', 'revision', 'builtAt', 'schemaFingerprint', 'dataEpoch'].every(k => a[k] === b[k]);
}
module.exports = {
  UpdateError,
  requireThat,
  validateVersion,
  compareVersion,
  validateRepository,
  validateManifest,
  validateInstallPath,
  exactBody,
  sameBuild
};
