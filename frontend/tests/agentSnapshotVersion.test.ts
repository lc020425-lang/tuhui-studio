import { describe, expect, it } from 'vitest';
import { mergeAgentMessages, reconcileAgentMessageState } from '../src/store/agentEventReducer';
import type { AgentChatImageView, AgentChatMessage } from '../src/api/agent';

/**
 * 快照版本裁决回归测试。
 *
 * 同一轮消息会从三条通道回流：SSE 增量、`GET /sessions/:id` 详情、断线重连快照。
 * 网络抖动会让**更旧的快照后到**，浅合并会把它盖上去，用户就看到
 * 「已经完成的回复又转圈」或「完成的消息变成已取消」。这里用 `updatedAt`
 * 当版本水位，钉住「旧快照不许回退」这条规则。
 */

const message = (extra: Partial<AgentChatMessage> = {}): AgentChatMessage => ({
  id: 'assistant', role: 'assistant', content: '', status: 'streaming', error: '', images: [], imageCount: 0,
  provider: '', model: '', createdAt: '2026-10-25T00:00:00Z', completedAt: null, ...extra,
});

const image = (extra: Partial<AgentChatImageView> = {}): AgentChatImageView => ({
  id: 'image-a', position: 1, status: 'pending', prompt: '', imageUrl: null, thumbnailUrl: null, error: '', generationId: 'generation-1', ...extra,
});

describe('快照版本裁决', () => {
  it('更旧的快照不能把已完成的消息改回 streaming', () => {
    const done = message({ status: 'completed', content: '完整回复', completedAt: '2026-10-25T00:00:10Z', updatedAt: '2026-10-25T00:00:10Z' });
    const stale = message({ status: 'streaming', content: '', updatedAt: '2026-10-25T00:00:05Z' });

    const merged = mergeAgentMessages([done], [stale])[0];

    expect(merged.status).toBe('completed');
    expect(merged.content).toBe('完整回复');
    expect(merged.completedAt).toBe('2026-10-25T00:00:10Z');
  });

  it('更旧的快照不能把 completed 改成 cancelled', () => {
    const done = message({ status: 'completed', content: '已经写完了', completedAt: '2026-10-25T00:00:10Z', updatedAt: '2026-10-25T00:00:10Z' });
    const stale = message({ status: 'cancelled', content: '', error: '已停止生成', updatedAt: '2026-10-25T00:00:02Z' });

    const merged = mergeAgentMessages([done], [stale])[0];

    expect(merged.status).toBe('completed');
    expect(merged.error).toBe('');
    expect(merged.content).toBe('已经写完了');
  });

  it('更旧的快照不能覆盖已推进的思考状态', () => {
    const current = message({ status: 'streaming', content: '一半', updatedAt: '2026-10-25T00:00:08Z', activity: { phase: 'searching', label: '已找到 3 个来源' } });
    const stale = message({ status: 'streaming', content: '', updatedAt: '2026-10-25T00:00:01Z', activity: { phase: 'thinking', label: '思考中' } });

    const merged = mergeAgentMessages([current], [stale])[0];

    expect(merged.content).toBe('一半');
    expect(merged.activity?.phase).toBe('searching');
  });

  it('updatedAt 更新的快照可以推进状态', () => {
    const streaming = message({ status: 'streaming', content: '一半', updatedAt: '2026-10-25T00:00:01Z' });
    const done = message({ status: 'completed', content: '完整回复', completedAt: '2026-10-25T00:00:09Z', updatedAt: '2026-10-25T00:00:09Z' });

    const merged = mergeAgentMessages([streaming], [done])[0];

    expect(merged.status).toBe('completed');
    expect(merged.content).toBe('完整回复');
  });

  it('缺 updatedAt 时保持旧行为：终态不被非终态覆盖，正文更长的优先', () => {
    const done = message({ status: 'completed', content: '完成' });
    expect(mergeAgentMessages([done], [message({ status: 'streaming', content: '' })])[0].status).toBe('completed');

    const partial = message({ status: 'streaming', content: '更长的正文' });
    const shorter = message({ status: 'streaming', content: '短' });
    expect(mergeAgentMessages([partial], [shorter])[0].content).toBe('更长的正文');
  });

  it('缺 updatedAt 的两个终态冲突时保留旧终态，不随机抖动', () => {
    const done = message({ status: 'completed', content: '完成' });
    const merged = mergeAgentMessages([done], [message({ status: 'cancelled', content: '' })])[0];
    expect(merged.status).toBe('completed');
    // 幂等：重复合并同一个快照结果不变
    expect(mergeAgentMessages([merged], [message({ status: 'cancelled', content: '' })])[0].status).toBe('completed');
  });

  it('同版本终态冲突时保留旧状态，但接收新快照的错误与完成时间', () => {
    const cancelled = message({ status: 'cancelled', content: '', error: '', completedAt: null });
    const later = message({
      status: 'cancelled', content: '', error: '已停止文本生成；已提交的 2 张图片会继续完成',
      completedAt: '2026-10-25T00:00:12Z', updatedAt: '2026-10-25T00:00:12Z',
    });

    const merged = mergeAgentMessages([cancelled], [later])[0];

    expect(merged.status).toBe('cancelled');
    // 后到的取消原因不能被丢掉，否则 UI 只能回落到通用文案
    expect(merged.error).toBe('已停止文本生成；已提交的 2 张图片会继续完成');
    expect(merged.completedAt).toBe('2026-10-25T00:00:12Z');
    expect(merged.updatedAt).toBe('2026-10-25T00:00:12Z');
  });

  it('同版本终态冲突不覆盖已有的错误与完成时间', () => {
    const done = message({ status: 'completed', content: '完成', error: '图片 2 失败', completedAt: '2026-10-25T00:00:10Z', updatedAt: '2026-10-25T00:00:10Z' });
    const merged = mergeAgentMessages([done], [message({ status: 'cancelled', content: '', error: '', completedAt: null, updatedAt: '2026-10-25T00:00:10Z' })])[0];
    expect(merged.status).toBe('completed');
    expect(merged.error).toBe('图片 2 失败');
    expect(merged.completedAt).toBe('2026-10-25T00:00:10Z');
  });

  it('更旧的快照不能把已完成的图片降级', () => {
    const done = message({
      status: 'completed', content: '图好了', updatedAt: '2026-10-25T00:00:10Z',
      images: [image({ status: 'completed', imageUrl: '/owned-image' })], imageCount: 1,
    });
    const stale = message({
      status: 'streaming', updatedAt: '2026-10-25T00:00:03Z',
      images: [image({ status: 'pending' })], imageCount: 1,
    });

    const merged = mergeAgentMessages([done], [stale])[0];

    expect(merged.status).toBe('completed');
    expect(merged.images[0].status).toBe('completed');
    expect(merged.images[0].imageUrl).toBe('/owned-image');
  });

  it('旧快照补上的新图片仍然合并进来（图片状态机独立裁决）', () => {
    const done = message({ status: 'completed', updatedAt: '2026-10-25T00:00:10Z', images: [image({ id: 'image-a', status: 'completed' })], imageCount: 1 });
    const stale = message({
      status: 'streaming', updatedAt: '2026-10-25T00:00:04Z',
      images: [image({ id: 'image-a', status: 'pending' }), image({ id: 'image-b', position: 2, status: 'running' })], imageCount: 2,
    });

    const merged = mergeAgentMessages([done], [stale])[0];

    expect(merged.images.map(item => item.id)).toEqual(['image-a', 'image-b']);
    expect(merged.images[0].status).toBe('completed');
    expect(merged.images[1].status).toBe('running');
  });

  it('旧快照不会让 composer 重新进入流式态', () => {
    const done = message({ status: 'completed', content: '完成', updatedAt: '2026-10-25T00:00:10Z' });
    const reconciled = reconcileAgentMessageState([done], [message({ status: 'streaming', updatedAt: '2026-10-25T00:00:04Z' })]);
    expect(reconciled.messages[0].status).toBe('completed');
    expect(reconciled.streamingMessageId).toBeNull();
  });
});
