import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { currentBuildInfo } from './buildInfo';
import { UpdateError, updateErrors } from './errors';
import { isUpdateLogPhase, updateStageMessages } from './stages';
import { readUpdateToken } from './token';
import { isRecord, isStableVersion, isTimestamp, parseBuildInfo, type UpdateCommand, type UpdateOperation, type UpdateStatus } from './types';

const paths: Record<UpdateCommand, string> = { status: '/v1/status', check: '/v1/check', upgrade: '/v1/upgrade', rollback: '/v1/rollback' };
const unavailable = updateErrors.UPDATER_UNAVAILABLE[1];
const notConfigured = updateErrors.UPDATES_NOT_CONFIGURED[1];
function configuration(): { origin: string; token: string } | undefined {
  const value = process.env.UPDATE_UPDATER_URL?.trim();
  if (!value) return;
  const token = readUpdateToken();
  try {
    const url = new URL(value);
    // A server-configured origin only; never use a browser URL, path, credentials or redirect.
    if (!token || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return;
    return { origin: url.origin, token };
  } catch { return; }
}
function fallback(configured: boolean): UpdateStatus {
  return { current: currentBuildInfo(), updater: { configured, available: false, reason: configured ? unavailable : notConfigured }, rollback: { available: false, reason: '更新器未就绪，暂时无法验证是否存在兼容的回滚版本。' } };
}

/** Release checking may need three sequential, individually bounded 20-second upstream
 * requests. Status and durable operation acknowledgements retain the short budget.
 */
export function updaterTimeoutMs(command: UpdateCommand): number {
  return command === 'check' ? 65_000 : 10_000;
}

/** No ambient provider proxy, redirects, retries, unbounded buffers, or raw upstream errors. */
function exchange(origin: string, token: string, command: UpdateCommand, body?: object): Promise<{ status: number; value: unknown }> {
  return new Promise((resolve, reject) => {
    const url = new URL(paths[command], origin);
    const serialized = command === 'status' ? undefined : JSON.stringify(body);
    const transport = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const fail = () => reject(new UpdateError('UPDATER_UNAVAILABLE'));
    const req = transport(url, {
      method: command === 'status' ? 'GET' : 'POST', agent: false,
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', ...(serialized ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(serialized) } : {}) },
    }, res => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 256 * 1024) { req.destroy(); fail(); return; }
        chunks.push(chunk);
      });
      res.on('error', fail);
      res.on('aborted', fail);
      res.on('end', () => {
        try {
          if (!/^application\/json(?:;|$)/i.test(res.headers['content-type'] || '')) throw new Error();
          resolve({ status: res.statusCode ?? 503, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        } catch { fail(); }
      });
    });
    const timer = setTimeout(() => { req.destroy(); fail(); }, updaterTimeoutMs(command));
    timer.unref();
    req.once('close', () => clearTimeout(timer));
    req.on('error', fail);
    req.end(serialized);
  });
}

function decode(value: unknown, token: string): UpdateStatus {
  const invalid = () => { throw new UpdateError('UPDATER_UNAVAILABLE'); };
  // Refuse a credential reflected in any protocol field (including release notes).
  if (JSON.stringify(value).includes(token)) return invalid();
  if (!isRecord(value) || !isRecord(value.updater) || typeof value.updater.available !== 'boolean' || typeof value.updater.configured !== 'boolean'
      || !isRecord(value.rollback) || typeof value.rollback.available !== 'boolean') return invalid();
  const status: UpdateStatus = { current: currentBuildInfo(), updater: { configured: true, available: value.updater.available }, rollback: { available: value.rollback.available } };
  if (!status.updater.available) status.updater.reason = unavailable;
  if (value.rollback.available) {
    if (!isStableVersion(value.rollback.version)) return invalid();
    status.rollback.version = value.rollback.version;
  } else status.rollback.reason = '目前没有可用的兼容回滚。迁移指纹或数据兼容代次变化时，需要管理员单独审核恢复方案；不会自动恢复数据库备份。';
  if (value.release !== undefined) {
    const r = value.release;
    const build = parseBuildInfo(r);
    if (!isRecord(r) || !build || typeof r.image !== 'string' || r.image.length > 512 || !/^ghcr\.io\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/.test(r.image)
        || !isTimestamp(r.publishedAt) || typeof r.notes !== 'string' || r.notes.length > 65536 || typeof r.url !== 'string' || r.url.length > 2048) return invalid();
    try { const url = new URL(r.url); if (url.protocol !== 'https:' || url.username || url.password) return invalid(); } catch { return invalid(); }
    status.release = { ...build, image: r.image, publishedAt: r.publishedAt, notes: r.notes, url: r.url };
  }
  if (value.operation !== undefined) {
    const op = value.operation;
    if (!isRecord(op) || typeof op.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(op.id)
        || (op.kind !== 'upgrade' && op.kind !== 'rollback') || typeof op.phase !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(op.phase)
        || typeof op.active !== 'boolean' || !isTimestamp(op.startedAt) || !isTimestamp(op.updatedAt) || !isStableVersion(op.targetVersion)
        || !Array.isArray(op.logs) || op.logs.length > 500
        || (op.recoveryRequired !== undefined && typeof op.recoveryRequired !== 'boolean')) return invalid();
    const logs = op.logs.map((log): UpdateOperation['logs'][number] => {
      if (!isRecord(log) || !isTimestamp(log.at) || (log.level !== 'info' && log.level !== 'error') || typeof log.message !== 'string' || log.message.length > 2048) return invalid();
      if (isUpdateLogPhase(log.phase)) return { at: log.at, level: log.level, phase: log.phase, message: updateStageMessages[log.phase] };
      // Backwards-compatible old logs have no phase. Never guess a stage from arbitrary text.
      return { at: log.at, level: log.level, message: log.level === 'error' ? '更新器阶段未完成，请查看操作状态和恢复要求。' : '更新器已记录一条进度，请查看当前操作状态。' };
    });
    status.operation = { id: op.id, kind: op.kind, phase: op.phase, active: op.active, startedAt: op.startedAt, updatedAt: op.updatedAt, targetVersion: op.targetVersion, logs };
    if (typeof op.recoveryRequired === 'boolean') status.operation.recoveryRequired = op.recoveryRequired;
    if (op.error !== undefined) status.operation.error = '更新操作未安全完成。请按当前恢复要求处理，必要时执行兼容回滚；不会自动覆盖数据库。';
  }
  return status;
}

export async function callUpdater(command: UpdateCommand, body?: object): Promise<{ statusCode: number; status: UpdateStatus }> {
  const config = configuration();
  if (!config) {
    if (command === 'status') return { statusCode: 200, status: fallback(false) };
    throw new UpdateError('UPDATES_NOT_CONFIGURED');
  }
  try {
    const response = await exchange(config.origin, config.token, command, body);
    if (response.status >= 400 && response.status < 500 && isRecord(response.value)) {
      const code = response.value.code;
      if (code === 'BUSY' || code === 'RECOVERY_REQUIRED' || code === 'CHECK_REQUIRED' || code === 'VERSION_ORDER' || code === 'ROLLBACK_UNSAFE') throw new UpdateError(code);
    }
    if (response.status === 409) throw new UpdateError('UPDATE_CONFLICT');
    if (response.status !== 200 && response.status !== 202) throw new UpdateError('UPDATER_UNAVAILABLE');
    return { statusCode: command === 'status' ? 200 : response.status, status: decode(response.value, config.token) };
  } catch (error) {
    if (command === 'status') return { statusCode: 200, status: fallback(true) };
    if (error instanceof UpdateError) throw error;
    throw new UpdateError('UPDATER_UNAVAILABLE');
  }
}
