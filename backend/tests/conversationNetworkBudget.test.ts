import { describe, expect, it, vi } from 'vitest';
import { plannedConversationQuery, withConversationNetworkDeadline } from '../src/services/conversationNetwork';

describe('conversation network budget', () => {
  it('ends a hanging search and permits the next operation', async () => {
    const parent = new AbortController();
    let searchSignal: AbortSignal | undefined;
    await expect(withConversationNetworkDeadline(parent.signal, signal => {
      searchSignal = signal;
      return new Promise(() => undefined);
    }, 15)).rejects.toMatchObject({ statusCode: 504 });
    expect(searchSignal?.aborted).toBe(true);
    expect(parent.signal.aborted).toBe(false);
    await expect(withConversationNetworkDeadline(parent.signal, async () => 'next reply', 50)).resolves.toBe('next reply');
  });
  it('propagates a user cancellation to the active lookup', async () => {
    const parent = new AbortController();
    const cancelled = vi.fn();
    const pending = withConversationNetworkDeadline(parent.signal, signal => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { cancelled(); reject(new Error('cancelled')); }, { once: true });
    }), 1000);
    await Promise.resolve();
    parent.abort();
    await expect(pending).rejects.toMatchObject({ statusCode: 499 });
    expect(cancelled).toHaveBeenCalledOnce();
  });
  it('does not start a lookup after cancellation', async () => {
    const parent = new AbortController(); parent.abort(); const work = vi.fn();
    await expect(withConversationNetworkDeadline(parent.signal, work)).rejects.toMatchObject({ statusCode: 499 });
    expect(work).not.toHaveBeenCalled();
  });
  it('uses only the current planning result and respects no-network instructions', () => {
    const marker = '<<<WEB_SEARCH {"query":"first"} >>>\n<<<WEB_SEARCH {"query":"second"} >>>';
    expect(plannedConversationQuery('请查询资料', marker)).toBe('first');
    expect(plannedConversationQuery('不用联网，只看附件', marker)).toBe('');
    expect(plannedConversationQuery('继续优化配色', '可以调整配色。')).toBe('');
  });
});
