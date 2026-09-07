'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  randomBytes
} = require('node:crypto');
const {
  requireThat
} = require('./contract.cjs');
function createStore(directory) {
  const root = fs.realpathSync(directory);
  requireThat(!fs.lstatSync(directory).isSymbolicLink());
  const file = name => path.join(root, name);
  function read(name) {
    const p = file(name);
    requireThat(fs.lstatSync(p).isFile() && !fs.lstatSync(p).isSymbolicLink() && fs.statSync(p).size < 262144, 'INVALID_STATE', '更新器本地状态不可安全读取', 503);
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  }
  function atomic(name, value) {
    const p = file(name);
    if (fs.existsSync(p)) requireThat(!fs.lstatSync(p).isSymbolicLink(), 'INVALID_STATE', '拒绝覆盖符号链接', 503);
    const temporary = file('.' + name + '.' + randomBytes(8).toString('hex'));
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temporary, p);
    if (process.platform !== 'win32') {
      const dir = fs.openSync(root, 'r');
      try {
        fs.fsyncSync(dir);
      } finally {
        fs.closeSync(dir);
      }
    }
  }
  function validId(id) {
    requireThat(typeof id === 'string' && /^[a-f0-9]{32}$/.test(id));
  }
  return {
    read: () => read('current.json'),
    write: value => atomic('current.json', value),
    hold(id, {
      previousId
    } = {}) {
      validId(id);
      if (fs.existsSync(file('maintenance.lock'))) {
        const old = read('maintenance.lock');
        requireThat(old.operationId === id || previousId && old.operationId === previousId, 'MAINTENANCE_OWNED', '维护锁属于另一操作，需要管理员核查');
      }
      atomic('maintenance.lock', {
        operationId: id
      }); // App needs read-only access to this marker, not the updater journal.
      fs.chmodSync(file('maintenance.lock'), 0o644);
    },
    release(id) {
      validId(id);
      const old = read('maintenance.lock');
      requireThat(old.operationId === id, 'MAINTENANCE_OWNED', '不能解除不属于当前操作的维护锁');
      fs.unlinkSync(file('maintenance.lock'));
      if (process.platform !== 'win32') {
        const fd = fs.openSync(root, 'r');
        try {
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
      }
    },
    image(image) {
      atomic('image.override.json', {
        services: {
          app: {
            image
          }
        }
      });
    }
  };
}
module.exports = {
  createStore
};
