import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentChatMessage, AgentCancelSummary, AgentSseHandlers, SourceRecord, AgentPublicSummary } from '../src/api/agent';
import { AgentMessageList } from '../src/components/agent/AgentMessageList';
import { reduceAgentMessages } from '../src/store/agentEventReducer';

vi.mock('../src/components/agent/ChatAttachments', () => ({ ChatAttachmentCard: () => null }));
const base = (patch: Partial<AgentChatMessage> = {}): AgentChatMessage => ({
  id: 'assistant-1', role: 'assistant', content: 'OK', status: 'streaming', error: '', images: [], imageCount: 0,
  provider: 'fixture', model: 'fixture-model', createdAt: '2026-10-29T00:00:00Z', completedAt: null,
  revision: 4, textOffset: 2, offsetUnit: 'utf16', activity: { phase: 'searching', label: '正在检索', observedAt: '2026-10-29T00:00:01Z', eventId: 'activity-1' },
  ...patch,
});
const source: SourceRecord = { id: 'source-1', url: 'https://example.test/a', title: '来源 A', type: 'provider_search', observedAt: '2026-10-29T00:00:02Z', eventId: 'event-source' };
const summary: AgentPublicSummary = { id: 'summary-1', eventId: 'event-summary', text: '供应商公开摘要', type: 'publicSummary', observedAt: '2026-10-29T00:00:02Z' };
const cancelled: AgentCancelSummary = { textStopped: true, unsubmittedStopped: true, acceptedImagesContinue: 'unknown', pendingImages: null, reason: '供应商数量暂不可用' };
afterEach(cleanup);

describe('Agent 元数据状态事件与即时取消摘要', () => {
  it('同版本来源事件保留真实活动且不请求错误补偿', () => {
    const [next] = reduceAgentMessages([base()], { type: 'status', messageId: 'assistant-1', revision: 4, textOffset: 2, offsetUnit: 'utf16', sources: [source] });
    expect(next).toMatchObject({ revision: 4, textOffset: 2, sources: [source] });
    expect(next.needsDetail).toBeUndefined();
    expect(next.activity).toMatchObject({ phase: 'searching', label: '正在检索' });
    expect(Object.hasOwn(next, 'publicSummaries')).toBe(false);
    expect(Object.hasOwn(next, 'activities')).toBe(false);
  });
  it('纯摘要事件不创建 undefined 活动', () => {
    const [next] = reduceAgentMessages([base({ activity: null })], { type: 'status', messageId: 'assistant-1', revision: 4, textOffset: 2, publicSummaries: [summary] });
    expect(next.publicSummaries).toEqual([summary]);
    expect(next.activity).toBeNull();
    expect(next.needsDetail).toBeUndefined();
  });
  it('缺少活动字段时保持原来没有 activity 字段', () => {
    const initial = base();
    delete initial.activity;
    const [next] = reduceAgentMessages([initial], { type: 'status', messageId: initial.id, revision: 4, textOffset: 2, sources: [source] });
    expect(Object.hasOwn(next, 'activity')).toBe(false);
  });
  it('同版本来源增量去重且保留前一来源和其他元数据', () => {
    const second = { ...source, id: 'source-2', title: '来源 B', url: 'https://example.test/b' };
    const initial = base({ sources: [source], publicSummaries: [summary] });
    const event = { type: 'status' as const, messageId: initial.id, revision: 4, textOffset: 2, sources: [second] };
    const [next] = reduceAgentMessages([initial], event);
    const [repeated] = reduceAgentMessages([next], event);
    expect(repeated.sources).toEqual([source, second]);
    expect(repeated.publicSummaries).toEqual([summary]);
    expect(repeated.needsDetail).toBeUndefined();
  });
  it('同版本活动数组与取消摘要单独事件可以合并', () => {
    const activities = [{ phase: 'reading' as const, label: '读取来源', eventId: 'read-1', observedAt: source.observedAt }];
    const [next] = reduceAgentMessages([base()], { type: 'status', messageId: 'assistant-1', revision: 4, textOffset: 2, activities, cancel: cancelled });
    expect(next.activities).toEqual(activities);
    expect(next.cancel).toEqual(cancelled);
    expect(next.activity?.label).toBe('正在检索');
    expect(next.needsDetail).toBeUndefined();
  });
  it('低 revision 元数据和取消摘要均不覆盖较新版本', () => {
    const initial = base();
    const [next] = reduceAgentMessages([initial], { type: 'status', messageId: initial.id, revision: 3, textOffset: 2, sources: [source], publicSummaries: [summary], cancel: cancelled });
    expect(next).toBe(initial);
    expect(next.sources).toBeUndefined();
    expect(next.cancel).toBeUndefined();
  });
  it('元数据 offset 冲突只标记详情补偿而不接受字段', () => {
    const [next] = reduceAgentMessages([base()], { type: 'status', messageId: 'assistant-1', revision: 4, textOffset: 3, sources: [source], cancel: cancelled });
    expect(next).toMatchObject({ content: 'OK', revision: 4, textOffset: 2, needsDetail: true });
    expect(next.sources).toBeUndefined();
    expect(next.cancel).toBeUndefined();
  });
  it('终态后的 offset 冲突仍请求详情补偿且清空活动', () => {
    const [next] = reduceAgentMessages([base({ status: 'completed' })], { type: 'status', messageId: 'assistant-1', revision: 4, textOffset: 3, sources: [source] });
    expect(next).toMatchObject({ status: 'completed', needsDetail: true, activity: null, activities: [] });
    expect(next.sources).toBeUndefined();
  });
  it('正常 phase 状态仍更新真实活动', () => {
    const [next] = reduceAgentMessages([base()], { type: 'status', messageId: 'assistant-1', revision: 5, textOffset: 2, phase: 'reading', label: '正在读取页面' });
    expect(next.activity).toMatchObject({ phase: 'reading', label: '正在读取页面' });
    expect(next.revision).toBe(5);
  });
  it('只包含部分活动字段时不生成半截 activity', () => {
    const [next] = reduceAgentMessages([base({ activity: null })], { type: 'status', messageId: 'assistant-1', revision: 4, textOffset: 2, phase: 'reading', sources: [source] });
    expect(next.activity).toBeNull();
    expect(next.sources).toEqual([source]);
    expect(next.needsDetail).toBeUndefined();
  });
  it('done 立即保存取消摘要并清空 activity 与 activities', () => {
    const initial = base({ activities: [{ phase: 'reading', label: '读取来源', eventId: 'read-1' }] });
    const [next] = reduceAgentMessages([initial], { type: 'done', messageId: initial.id, revision: 5, textOffset: 2, content: 'OK', status: 'cancelled', imageCount: 0, sources: [source], publicSummaries: [summary], cancel: cancelled });
    expect(next).toMatchObject({ status: 'cancelled', cancel: cancelled, activity: null, activities: [], sources: [source], publicSummaries: [summary] });
  });
  it('done 不带新取消摘要时保留已有摘要', () => {
    const [next] = reduceAgentMessages([base({ cancel: cancelled })], { type: 'done', messageId: 'assistant-1', revision: 5, textOffset: 2, content: 'OK', status: 'cancelled', imageCount: 0 });
    expect(next.cancel).toEqual(cancelled);
  });
  it('done 取消计数为 null 时当次渲染未知而不是 0', () => {
    const [next] = reduceAgentMessages([base()], { type: 'done', messageId: 'assistant-1', revision: 5, textOffset: 2, content: 'OK', status: 'cancelled', imageCount: 0, cancel: cancelled });
    render(createElement(AgentMessageList, { messages: [next], loading: false, modelsMissing: false, onOpenFiles: () => undefined }));
    expect(screen.getByText('文本已停止。')).toBeInTheDocument();
    expect(screen.getByText(/图片继续情况尚未确认/)).toBeInTheDocument();
    expect(screen.queryByText(/0 张图片|没有待完成/)).not.toBeInTheDocument();
  });
  it('终态收到后续元数据时保留来源但不重开活动', () => {
    const [next] = reduceAgentMessages([base({ status: 'cancelled', cancel: cancelled })], { type: 'status', messageId: 'assistant-1', revision: 5, textOffset: 2, phase: 'reading', label: '迟到活动', sources: [source], activities: [{ phase: 'reading', label: '迟到活动', eventId: 'late' }] });
    expect(next).toMatchObject({ status: 'cancelled', content: 'OK', activity: null, activities: [], sources: [source], revision: 5 });
    expect(next.cancel).toEqual(cancelled);
  });
  it('冲突 done 不把原终态变成另一个终态', () => {
    const initial = base({ status: 'cancelled', cancel: cancelled, revision: 5, activity: null, activities: [] });
    const [next] = reduceAgentMessages([initial], { type: 'done', messageId: initial.id, revision: 6, textOffset: 2, content: 'OK', status: 'completed', imageCount: 0 });
    expect(next).toMatchObject({ status: 'cancelled', cancel: cancelled, activity: null, activities: [], needsDetail: true });
  });
  it('SSE handler 类型允许仅元数据 status 和带取消摘要 done', () => {
    const handlers: AgentSseHandlers = { onStatus: vi.fn(), onDone: vi.fn() };
    handlers.onStatus?.({ revision: 4, textOffset: 2, sources: [source] });
    handlers.onDone?.({ messageId: 'assistant-1', content: 'OK', status: 'cancelled', imageCount: 0, revision: 5, textOffset: 2, cancel: cancelled });
    expect(handlers.onStatus).toHaveBeenCalledWith(expect.objectContaining({ sources: [source] }));
    expect(handlers.onDone).toHaveBeenCalledWith(expect.objectContaining({ cancel: cancelled }));
  });
});
