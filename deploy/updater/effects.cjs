'use strict';

const {
  requireThat,
  sameBuild
} = require('./contract.cjs');
const {
  boundedJson
} = require('./releases.cjs');
function createEffects({
  commands,
  releases,
  token,
  fetch: fetcher = fetch,
  wait = ms => new Promise(r => setTimeout(r, ms)),
  timeoutMs = 120000
}) {
  const status = async () => boundedJson(await fetcher('http://app:3001/api/internal/update/status', {
    headers: {
      Authorization: 'Bearer ' + token
    },
    redirect: 'error',
    signal: AbortSignal.timeout(5000)
  }));
  return {
    ...commands,
    latest: () => releases.latest(),
    async drain(source, id, {
      recovery = false
    } = {}) {
      await commands.assertSingleUpdater();
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        let info;
        try {
          info = await status();
        } catch {
          if (recovery && (await commands.appStopped())) return;
          await wait(1000);
          continue;
        }
        requireThat(info.storageSafe === true, 'STORAGE_NOT_PERSISTENT', '有数据库或文件存储不在部署的持久目录，拒绝自动升级', 409);
        if (!recovery) requireThat(sameBuild(info.current, source), 'SOURCE_MISMATCH', '当前运行版本与本机发布记录不一致，不能自动升级');
        requireThat(Number.isInteger(info.blockingJobs) && info.blockingJobs >= 0 && Number.isInteger(info.queuedJobs) && info.queuedJobs >= 0, 'INVALID_HEALTH', '应用未提供有效任务检查', 503);
        if (info.maintenance?.enabled === true && info.maintenance.drained === true && info.maintenance.uncertain === false && info.maintenance.requests === 0 && info.maintenance.jobs === 0 && info.blockingJobs === 0) return;
        await wait(1000);
      }
      requireThat(false, 'DRAIN_TIMEOUT', '仍有活动或不确定任务，拒绝替换应用；维护保持', 409);
    },
    async healthy(target) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          const info = await status();
          if (sameBuild(info.current, target) && info.maintenance?.enabled === true) {
            const response = await fetcher('http://app:3001/api/health', {
              redirect: 'error',
              signal: AbortSignal.timeout(5000)
            });
            const health = await boundedJson(response);
            if (health.status === 'ok') return;
          }
        } catch {/* GET-only health polling; never triggers generation or repeats a model call. */}
        await wait(1000);
      }
      requireThat(false, 'HEALTH_TIMEOUT', '新版本没有通过健康检查；维护保持，不覆盖数据库', 503);
    }
  };
}
module.exports = {
  createEffects
};
