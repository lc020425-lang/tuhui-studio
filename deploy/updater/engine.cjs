'use strict';

const {
  randomBytes
} = require('node:crypto');
const {
  requireThat,
  validateVersion,
  validateManifest,
  compareVersion
} = require('./contract.cjs');
const stageMessages = {
  pulling: '正在拉取固定摘要镜像；此阶段不会停止应用',
  validating: '核对镜像内版本与发布清单',
  draining: '已进入维护，等待活动和不确定任务安全结束',
  backup: '为当前 SQLite 创建一致性快照（不覆盖任何旧备份）',
  preflight: '在隔离副本中验证迁移历史并预演迁移',
  replacing: '仅替换本项目 app 容器，维护锁仍保持',
  health: '核对新应用版本与数据库健康',
  resuming: '健康验证通过，准备解除维护',
  completed: '操作完成，已恢复业务访问'
};
function createUpdater({
  store,
  effects,
  imageRepository
}) {
  const state = store.read();
  requireThat(state && state.format === 1, 'INVALID_STATE', '更新器状态文件无效，需要管理员检查', 503);
  state.current = validateManifest(state.current, imageRepository);
  for (const key of ['previous', 'recoveryTarget']) if (state[key]) state[key] = validateManifest(state[key], imageRepository);
  if (state.operation) {
    for (const key of ['source', 'target']) if (state.operation[key]) state.operation[key] = validateManifest(state.operation[key], imageRepository);
  }
  if (state.release) state.release = {
    ...validateManifest(state.release, imageRepository),
    notes: String(state.release.notes || '').slice(0, 20000),
    publishedAt: state.release.publishedAt,
    url: state.release.url
  };
  requireThat(Number.isSafeInteger(state.dataEpoch) && state.dataEpoch > 0 && /^[a-f0-9]{64}$/.test(state.schemaFingerprint), 'INVALID_STATE', '数据库兼容状态无效', 503);
  const validId = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
  requireThat(!state.holdOwner || validId(state.holdOwner), 'INVALID_STATE', '维护归属日志无效', 503);
  if (state.pendingHold) requireThat(validId(state.pendingHold.to) && (!state.pendingHold.from || validId(state.pendingHold.from)), 'INVALID_STATE', '维护交接日志无效', 503);
  let busy = false,
    task = Promise.resolve();
  const save = () => store.write(state),
    now = () => new Date().toISOString();
  // Journal both sides BEFORE renaming a hold. Either the old or new file is
  // accepted after a crash; an unrelated operator's lock is never adopted.
  function ensureHold(id) {
    requireThat(validId(id), 'INVALID_STATE', '操作身份无效', 503);
    const previousId = state.pendingHold?.to === id ? state.pendingHold.from : state.holdOwner;
    state.pendingHold = {
      from: previousId || null,
      to: id
    };
    state.needsRecovery = true;
    state.recoveryTarget ||= state.operation?.source || state.current;
    save();
    store.hold(id, {
      previousId: previousId || undefined
    });
    state.holdOwner = id;
    delete state.pendingHold;
    save();
  }
  if (state.operation?.active) {
    ensureHold(state.operation.id);
    state.operation = {
      ...state.operation,
      phase: 'interrupted',
      active: false,
      updatedAt: now(),
      error: '更新器曾在操作途中中断；没有自动重试或恢复旧数据库。请执行兼容回滚或由管理员检查。'
    };
    save();
  } else if (state.needsRecovery) {
    ensureHold(state.pendingHold?.to || state.holdOwner || state.operation?.id);
  }
  const rollbackTarget = () => state.needsRecovery ? state.recoveryTarget : state.previous;
  const rollback = () => {
    const candidate = rollbackTarget(),
      compatible = !!candidate && candidate.schemaFingerprint === state.schemaFingerprint && candidate.dataEpoch === state.dataEpoch;
    return {
      available: !busy && compatible,
      ...(candidate ? {
        version: candidate.version
      } : {}),
      reason: busy ? '当前操作尚未结束' : !candidate ? '没有本机记录的前一版本' : !compatible ? '数据库迁移或数据兼容代次已变化；禁止用旧版本/旧备份覆盖，请由管理员执行单独审核的恢复' : state.needsRecovery ? '可用原版本镜像恢复服务；保留当前数据库与上传文件' : '仅回退镜像；保留当前数据库与上传文件'
    };
  };
  const status = () => {
    const {
      source,
      target,
      ...operation
    } = state.operation || {};
    return structuredClone({
      current: state.current,
      updater: {
        configured: true,
        available: true
      },
      ...(state.release ? {
        release: state.release
      } : {}),
      ...(state.operation ? {
        operation: {
          ...operation,
          recoveryRequired: state.needsRecovery === true
        }
      } : {}),
      rollback: rollback()
    });
  };
  function stage(phase) {
    state.operation.phase = phase;
    state.operation.updatedAt = now();
    state.operation.logs = [...state.operation.logs, {
      at: now(),
      level: 'info',
      phase,
      message: stageMessages[phase]
    }].slice(-128);
    save();
  }
  async function execute() {
    const {
      id,
      source,
      target,
      kind
    } = state.operation;
    try {
      stage('pulling');
      await effects.pull(target, id);
      stage('validating');
      await effects.verify(target, id);
      ensureHold(id);
      stage('draining');
      await effects.drain(source, id, {
        recovery: kind === 'rollback'
      });
      stage('backup');
      await effects.backup(id, source);
      stage('preflight');
      await effects.preflight(target, id, kind);
      // Conservative target schema is durable before the first actual migration.
      state.schemaFingerprint = target.schemaFingerprint;
      state.dataEpoch = target.dataEpoch;
      stage('replacing');
      await effects.replace(target, id);
      stage('health');
      await effects.healthy(target, id);
      // Do not destroy the recorded prior release just because an attempt started.
      state.current = target;
      if (source.image !== target.image) state.previous = source;
      stage('resuming');
      store.release(id);
      state.holdOwner = null;
      state.needsRecovery = false;
      delete state.recoveryTarget;
      stage('completed');
      state.operation.active = false;
      save();
    } catch {
      state.operation.phase = 'failed';
      state.operation.active = false;
      state.operation.updatedAt = now();
      state.operation.error = '操作未完成。' + (state.needsRecovery ? '维护保持；没有自动重试，没有覆盖数据库。可用时执行兼容回滚，否则请管理员检查。' : '本次未切换应用，可重新检查发布后再试。');
      state.operation.logs = [...state.operation.logs, {
        at: now(),
        level: 'error',
        phase: 'failed',
        message: state.operation.error
      }].slice(-128);
      save();
    } finally {
      busy = false;
    }
  }
  return {
    status,
    idle: () => task,
    async check() {
      requireThat(!busy, 'BUSY', '已有更新操作，请等待');
      busy = true;
      try {
        const latest = await effects.latest();
        state.release = {
          ...validateManifest(latest, imageRepository),
          notes: String(latest.notes || '').slice(0, 20000),
          publishedAt: String(latest.publishedAt || ''),
          url: String(latest.url || '')
        };
        save();
        return status();
      } finally {
        busy = false;
      }
    },
    async start(kind, version) {
      requireThat(!busy, 'BUSY', '已有更新操作，请等待');
      // A caught rename/fsync error may have transferred the file but not the journal.
      // Reconcile that durable handoff before admitting a different operation identity.
      if (state.pendingHold) ensureHold(state.pendingHold.to);
      validateVersion(version);
      requireThat(kind === 'upgrade' || kind === 'rollback');
      let target;
      if (kind === 'upgrade') {
        requireThat(!state.needsRecovery, 'RECOVERY_REQUIRED', '上次操作需恢复，不能继续升级');
        requireThat(state.release?.version === version, 'CHECK_REQUIRED', '请先检查并确认目标版本');
        requireThat(compareVersion(version, state.current.version) > 0, 'VERSION_ORDER', '升级目标必须高于当前版本');
        target = validateManifest(state.release, imageRepository);
      } else {
        const candidate = rollbackTarget();
        requireThat(rollback().available && candidate.version === version, 'ROLLBACK_UNSAFE', '没有可安全回退的匹配版本');
        target = candidate;
      }
      busy = true;
      state.operation = {
        id: randomBytes(16).toString('hex'),
        source: state.current,
        target,
        kind,
        phase: 'queued',
        active: true,
        startedAt: now(),
        updatedAt: now(),
        targetVersion: target.version,
        logs: []
      };
      try {
        save();
      } catch (error) {
        busy = false;
        throw error;
      }
      task = new Promise(resolve => setImmediate(resolve)).then(execute);
      return status();
    }
  };
}
module.exports = {
  createUpdater
};
