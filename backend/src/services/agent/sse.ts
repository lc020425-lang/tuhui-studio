import { randomUUID } from 'crypto';
import type { Response } from 'express';
import { detachMaintenanceTransport, isMaintenanceActive } from '../maintenance';
/** SSE 事件名（前端唯一契约）。 */
export type AgentSseEvent = 'ready' | 'update' | 'start' | 'status' | 'delta' | 'image' | 'image-update' | 'done' | 'error';
export type AgentSseEmitter = (event: AgentSseEvent, data: unknown) => void;

export interface AgentSse {
  readonly closed: boolean;
  emit: AgentSseEmitter;
  close: () => void;
}

const openStreams = new Set<() => void>();
export function closeAgentStreams() { for (const close of [...openStreams]) close(); }
const SSE_HEARTBEAT_MS = 15_000;

/**
 * 设置 SSE 响应头并返回写入器。写失败（客户端已断开）一律静默，绝不抛错。
 * `no-transform` 让生产环境的 compression 中间件跳过缓冲。
 */
export function createAgentSse(res: Response, sessionId?: string): AgentSse {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  detachMaintenanceTransport(res);

  let closed = false;
  const heartbeat = setInterval(() => {
    if (closed) return;
    if (isMaintenanceActive()) { close(); return; }
    try {
      res.write(': ping\n\n');
    } catch {
      close();
    }
  }, SSE_HEARTBEAT_MS);
  // Node 进程不应因为一个 SSE 心跳而保持存活。
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  const close = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    openStreams.delete(close);
    try {
      if (!res.writableEnded && !res.destroyed) res.end();
    } catch {
      // The socket may already be gone; there is nothing left to release.
    }
  };

  openStreams.add(close);
  res.once?.('close', close);
  return {
    get closed() { return closed; },
    emit: (event, data) => {
      if (closed) return;
      try {
        const value = data && typeof data === 'object' ? data as Record<string, unknown> : {};
        const envelope = {version: 1, eventId: randomUUID(),sessionId,type:event,occurredAt:new Date().toISOString(),offsetUnit:'utf16',payload:data,...value};
        res.write(`id: ${envelope.eventId}\nevent: ${event}\ndata: ${JSON.stringify(envelope)}\n\n`);
      } catch {
        close();
      }
    },
    close,
  };
}
