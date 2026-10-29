import { logger } from '../../utils/logger';
/** Only explicit identifiers, timings and codes. Never prompts, keys, URLs or media tokens. */
export function logAgent(event: string, fields: Record<string, string | number | boolean | null | undefined> = {}, level: 'info' | 'warn' = 'info'): void {
  logger[level](event, { traceId: fields.traceId || fields.messageId || fields.sessionId || null, kind: 'agent_text', phase: event, errorCode: null, ...fields });
}
