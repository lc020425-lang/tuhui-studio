'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const prefix = 'drawing-schema-check-';
function samePath(left, right) {
  const normalize = value => process.platform === 'win32' ? value.toLowerCase() : value;
  return normalize(path.resolve(left)) === normalize(path.resolve(right));
}
function fixtureDirectory(directory) {
  const supplied = path.resolve(directory);
  const root = fs.realpathSync(supplied);
  if (fs.lstatSync(supplied).isSymbolicLink() || !samePath(supplied, root)
    || !samePath(path.dirname(root), fs.realpathSync(os.tmpdir()))
    || !path.basename(root).startsWith(prefix) || path.basename(root) === prefix) {
    throw new Error('拒绝非测试临时目录');
  }
  return root;
}
function fixtureEntry(directory, name) {
  const root = fixtureDirectory(directory);
  if (!['client', 'platform-integration.db'].includes(name)) throw new Error('未知测试文件');
  const entry = path.join(root, name);
  if (fs.lstatSync(entry).isSymbolicLink() || !samePath(fs.realpathSync(entry), entry)) {
    throw new Error('拒绝链接测试文件');
  }
  return entry;
}
module.exports = { prefix, fixtureDirectory, fixtureEntry };
