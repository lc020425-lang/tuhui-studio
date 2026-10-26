import { publishAgentEvent } from '../services/agent/events';
/** Only Agent-tagged tasks produce Agent notifications. No route, URL or transport dependency. */
export async function publishGenerationState(generationId: string, status: string, agentTurnId?: string): Promise<void> {
  if (agentTurnId) await publishAgentEvent({ type: 'generation', messageId: agentTurnId, generationId, status });
}
