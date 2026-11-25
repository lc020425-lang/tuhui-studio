import { publishAgentEvent } from '../services/agent/events';
import { synchronizeAgentGenerationWithSession } from '../services/agent/message-state';
import { logger } from '../utils/logger';
/** 仅Agent关联任务同步父版本；通知是提示，不能改变已提交的生图终态。 */
export async function publishGenerationState(generationId: string, _status: string, agentTurnId?: string): Promise<void> {
  if (!agentTurnId) return;
  let synced: { status: string; sessionId: string } | null;
  try {
    synced = await synchronizeAgentGenerationWithSession(agentTurnId, generationId);
  } catch {
    logger.warn('agent_generation_sync_failed', { generationId, messageId: agentTurnId, errorCode: 'AGENT_GENERATION_SYNC_FAILED' });
    return;
  }
  if (!synced) return;
  try {
    await publishAgentEvent({
      type: 'generation',
      messageId: agentTurnId,
      generationId,
      status: synced.status,
      ...(synced.sessionId ? { sessionId: synced.sessionId } : {}),
    }, true);
  } catch {
    logger.warn('agent_generation_notice_failed', { generationId, messageId: agentTurnId, errorCode: 'AGENT_GENERATION_NOTICE_FAILED' });
  }
}
