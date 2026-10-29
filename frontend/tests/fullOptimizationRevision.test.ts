import { describe, expect, it } from 'vitest';
import type { AgentChatMessage } from '../src/api/agent';
import { mergeAgentMessages, reduceAgentMessages } from '../src/store/agentEventReducer';
const message = (patch: Partial<AgentChatMessage> = {}): AgentChatMessage => ({ id: 'a', role: 'assistant', content: '', status: 'streaming', error: '', images: [], imageCount: 0, provider: '', model: '', createdAt: '2026-10-29T00:00:00Z', completedAt: null, revision: 1, textOffset: 0, ...patch });
describe('服务端 revision 与 UTF-16 正文裁决', () => {
  it('按 UTF-16 接收表情增量并去重', () => {
    const event = { type: 'delta' as const, messageId: 'a', text: '好😀', revision: 2, textOffset: 3, offset: 0 };
    const next = reduceAgentMessages([message()], event);
    expect(next[0].content).toBe('好😀');
    expect(next[0].textOffset).toBe(3);
    expect(reduceAgentMessages(next, event)[0]).toEqual(next[0]);
  });
  it('较旧 revision 即使时间更新也不能覆盖正文', () => {
    const old = message({ content: '新', textOffset: 1, revision: 8 });
    const next = message({ content: '旧', textOffset: 1, revision: 7, updatedAt: '2099-01-01T00:00:00Z' });
    expect(mergeAgentMessages([old], [next])[0].content).toBe('新');
  });
  it('同版异文保留现文并请求详情补偿', () => {
    const current = message({ content: '甲', textOffset: 1, revision: 2 });
    const conflict = message({ content: '乙', textOffset: 1, revision: 2 });
    const first = mergeAgentMessages([current], [conflict]);
    expect(first[0]).toMatchObject({ content: '甲', needsDetail: true });
    expect(mergeAgentMessages(first, [conflict])[0]).toMatchObject({ content: '甲', needsDetail: true });
    expect(mergeAgentMessages(first, [conflict], true)[0]).toMatchObject({ content: '乙', needsDetail: false });
  });
  it('offset 缺口不猜拼', () => {
    const next = reduceAgentMessages([message()], { type: 'delta', messageId: 'a', text: '后', revision: 3, textOffset: 4, offset: 0 });
    expect(next[0]).toMatchObject({ content: '', needsDetail: true });
  });
  it('revision缺口即使offset吻合也只请求详情', () => {
    const next = reduceAgentMessages([message()], { type: 'delta', messageId: 'a', text: '字', revision: 3, textOffset: 1, offset: 0 });
    expect(next[0]).toMatchObject({ content: '', needsDetail: true });
  });
  it('更高版本可修正同长正文而不是按长度取舍', () => {
    expect(mergeAgentMessages([message({ content: '甲', textOffset: 1, revision: 2 })], [message({ content: '乙', textOffset: 1, revision: 3 })])[0].content).toBe('乙');
  });
  it('完成事件清活动且迟到活动不能重开终态', () => {
    const initial = message({ activity: { phase: 'reading', label: '读取来源' } });
    const next = reduceAgentMessages([initial], { type: 'done', messageId: 'a', content: '完成', status: 'completed', imageCount: 0, revision: 2, textOffset: 2 });
    expect(next[0].activity).toBeNull();
    const late = reduceAgentMessages(next, { type: 'status', messageId: 'a', phase: 'reading', label: '旧活动', revision: 1, textOffset: 0 });
    expect(late[0].activity).toBeNull();
  });
});
