import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentMessageList } from '../src/components/agent/AgentMessageList';
import type { AgentChatMessage } from '../src/api/agent';
vi.mock('../src/components/agent/ChatAttachments', () => ({ ChatAttachmentCard: () => null }));
const base: AgentChatMessage = { id: 'a', role: 'assistant', content: '回答', status: 'completed', error: '', images: [], imageCount: 0, provider: '', model: '', createdAt: '2026-10-29T00:00:00Z', completedAt: null };
afterEach(() => { cleanup(); vi.useRealTimers(); });
describe('全量来源与真实等待', () => {
  it('折叠12条来源但展开后全部保留', () => {
    const sources = Array.from({ length: 12 }, (_, index) => ({ id: String(index), title: '文档' + index, url: 'https://docs.example.test/' + index, type: 'provider_search' as const, observedAt: '2026-10-29T00:00:00Z', eventId: 'e' + index }));
    render(<AgentMessageList messages={[{ ...base, sources }]} loading={false} modelsMissing={false} onOpenFiles={vi.fn()} />);
    expect(screen.getAllByRole('link')).toHaveLength(8);
    fireEvent.click(screen.getByRole('button', { name: '展开全部 12 条来源' }));
    expect(screen.getAllByRole('link')).toHaveLength(12);
  });
  it('正文链接不作为检索证据且危险来源不可点击', () => {
    const sources = [{ id: '1', title: '链接', url: 'https://docs.example.test/a', type: 'text_link' as const, observedAt: '', eventId: '' }, { id: '2', title: '私密', url: 'https://docs.example.test/a?token=secret', type: 'provider_search' as const, observedAt: '', eventId: '' }];
    render(<AgentMessageList messages={[{ ...base, sources }]} loading={false} modelsMissing={false} onOpenFiles={vi.fn()} />);
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByText('正文链接 · 非检索证据')).toBeInTheDocument();
  });
  it('无活动等待12秒后仍不伪造思考阶段', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-29T00:00:00Z'));
    render(<AgentMessageList messages={[{ ...base, content: '', status: 'streaming' }]} loading={false} modelsMissing={false} onOpenFiles={vi.fn()} />);
    await act(async () => { vi.advanceTimersByTime(14_000); });
    expect(screen.getByText('等待供应商响应 · 已等待 14 秒')).toBeInTheDocument();
    expect(screen.queryByText(/深入思考|组织回答|理解你的需求/)).not.toBeInTheDocument();
  });
  it('取消计数未知不渲染确切0', () => {
    render(<AgentMessageList messages={[{ ...base, status: 'cancelled', cancel: { textStopped: true, unsubmittedStopped: true, acceptedImagesContinue: 'unknown', pendingImages: null, reason: '数量暂不可用' } }]} loading={false} modelsMissing={false} onOpenFiles={vi.fn()} />);
    expect(screen.getByText(/图片继续情况尚未确认/)).toBeInTheDocument();
    expect(screen.queryByText(/0 张图片|没有待完成/)).not.toBeInTheDocument();
  });
  it('等待或thinking活动不显示伪思考阶段', () => {
    render(<AgentMessageList messages={[{ ...base, status: 'streaming', activities: [{ eventId: 'e', phase: 'thinking', label: '深入思考中', observedAt: '2026-10-29T00:00:00Z' }] }]} loading={false} modelsMissing={false} onOpenFiles={vi.fn()} />);
    expect(screen.queryByText('深入思考中')).not.toBeInTheDocument();
    expect(screen.getByText(/等待供应商响应/)).toBeInTheDocument();
  });
  it('展示真实供应商公开摘要而非隐藏思考', () => {
    render(<AgentMessageList messages={[{ ...base, publicSummaries: [{ id: 'summary', eventId: 'event', text: '公开摘要内容', type: 'publicSummary', observedAt: '2026-10-29T00:00:00Z' }] }]} loading={false} modelsMissing={false} onOpenFiles={vi.fn()} />);
    expect(screen.getByText('供应商公开摘要（非隐藏思考）')).toBeInTheDocument();
    expect(screen.getByText(/publicSummary/)).toBeInTheDocument();
  });
  it('真正展示取消摘要并明确图片继续', () => {
    render(<AgentMessageList messages={[{ ...base, status: 'cancelled', cancel: { textStopped: true, unsubmittedStopped: true, acceptedImagesContinue: true, pendingImages: 2, reason: '用户停止' } }]} loading={false} modelsMissing={false} onOpenFiles={vi.fn()} />);
    expect(screen.getByText('已提交的 2 张图片会继续生成。')).toBeInTheDocument();
    expect(screen.getByText('尚未提交的任务已阻止。')).toBeInTheDocument();
  });
});
