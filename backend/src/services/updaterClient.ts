import http from 'http';
import { HttpError } from '../utils/httpError';
import { updaterToken } from './updateCredentials';

export interface UpdateOperation {
  id: string; kind: 'upgrade' | 'rollback'; version: string; phase: string; active: boolean;
  startedAt: string; updatedAt: string; errorCode?: string;
  logs: Array<{ at: string; phase: string; message: string }>;
}
export interface UpdaterStatus {
  protocol?: number; capabilities?: string[]; available: boolean; reason?: string;
  current?: { version: string; image: string; [key: string]: unknown };
  previous?: { version: string; image: string; [key: string]: unknown };
  operation?: UpdateOperation;
  rollback: { available: boolean; version?: string; reason?: string };
  recoveryRequired: boolean;
}
function configuredSocket(): string {
  const socket = process.env.UPDATE_SOCKET_PATH?.trim();
  return socket?.startsWith('/') && !socket.includes('\0') ? socket : '';
}
export async function callUpdater<T>(endpoint: '/status' | '/operations', body?: object): Promise<T> {
  const token = updaterToken(); const socketPath = configuredSocket();
  if (!socketPath || token.length < 32) throw new HttpError(503, '尚未安装或连接独立更新服务，请按版本更新文档配置');
  return new Promise<T>((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = http.request({ socketPath, path: endpoint, method: payload ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.byteLength } : {}) } }, res => {
      const chunks: Buffer[] = []; let bytes = 0;
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 256 * 1024) { req.destroy(new Error('Updater response exceeds limit')); return; }
        chunks.push(chunk);
      });
      res.on('error', () => reject(new HttpError(503, '更新服务连接中断，请重新读取操作状态')));
      res.on('end', () => {
        try {
          const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            // Daemon messages are deliberately fixed codes, never Docker stderr or credentials.
            const safe = typeof value.error === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(value.error)
              ? value.error : '更新服务拒绝了请求';
            reject(new HttpError([400, 401, 409, 422, 503].includes(res.statusCode || 0) ? res.statusCode! : 503, safe)); return;
          }
          resolve(value as T);
        } catch { reject(new HttpError(503, '更新服务返回了无效状态')); }
      });
    });
    req.setTimeout(5_000, () => req.destroy(new Error('Updater timeout')));
    req.on('error', () => reject(new HttpError(503, '更新服务暂时不可用；请求可能已接收，请刷新状态后再操作')));
    req.end(payload);
  });
}
export async function getUpdaterStatus(): Promise<UpdaterStatus> {
  try {
    const status = await callUpdater<UpdaterStatus>('/status');
    if (status.protocol !== 1 || typeof status.available !== 'boolean' || !status.rollback
      || typeof status.rollback.available !== 'boolean' || typeof status.recoveryRequired !== 'boolean'
      || (status.capabilities !== undefined && (!Array.isArray(status.capabilities)
        || status.capabilities.length > 32
        || status.capabilities.some(value => typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(value))
        || new Set(status.capabilities).size !== status.capabilities.length))) {
      throw new HttpError(503, '更新服务协议不兼容');
    }
    return status;
  } catch (error) {
    return { available: false, reason: error instanceof HttpError ? error.message : '更新服务不可用',
      rollback: { available: false, reason: '更新服务未连接，无法核验本机回退记录' }, recoveryRequired: false };
  }
}
