import type { AgentChatSession, AgentImageModelOption, AgentLanguageModelOption } from '../api/agent';

/** Session provider can be a catalog key or a legacy raw provider ID. */
export function agentLanguageSelection(models: AgentLanguageModelOption[], session: Pick<AgentChatSession, 'provider' | 'model'> | null, preferred = ''): string {
  if (session) {
    const saved = models.find(option => option.value === session.provider)
      || models.find(option => option.provider === session.provider && option.model === session.model);
    if (saved) return saved.value;
  }
  return models.find(option => option.value === preferred)?.value || models[0]?.value || '';
}

export function agentImageModelValue(model: Pick<AgentImageModelOption, 'provider' | 'model'>): string {
  return JSON.stringify([model.provider, model.model]);
}

export function agentImageModelChoice(value: string): { provider: string; model: string } | undefined {
  if (!value) return undefined;
  try {
    const pair: unknown = JSON.parse(value);
    if (Array.isArray(pair) && pair.length === 2 && pair.every(item => typeof item === 'string' && item.trim())) return { provider: pair[0], model: pair[1] };
  } catch { /* Invalid saved values are not sent upstream. */ }
  return undefined;
}
