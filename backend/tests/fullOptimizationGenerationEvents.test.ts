import { beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  generation: { id: 'generation', status: 'completed', userId: 'owner' },
  image: null as { id: string; messageId: string; generationId: string; status: string } | null,
  message: { id: 'message', role: 'assistant', userId: 'owner', status: 'completed', revision: 4, textOffset: 5, content: '原有正文', cancelRequestedAt: null, leaseExpiresAt: null as Date | null },
  order: [] as string[], calls: 0, failSync: false, failNotice: false, heartbeatRace: false, casMisses: 0, tail: Promise.resolve(),
  publish: vi.fn(), warn: vi.fn(),
}));

vi.mock('../src/utils/prisma', () => {
  const tx = {
    $queryRaw: vi.fn(async () => { fixture.order.push('lock'); return []; }),
    agentChatImage: {
      findFirst: vi.fn(async ({ where }: { where: { messageId?: string; generationId?: string } }) => {
        if (!fixture.image || fixture.image.messageId !== where.messageId || fixture.image.generationId !== where.generationId) return null;
        return { ...fixture.image, generation: { ...fixture.generation }, message: { role: fixture.message.role, session: { userId: fixture.message.userId } } };
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id?: string; status?: string }; data: { status: string } }) => {
        if (!fixture.image || fixture.image.id !== where.id || fixture.image.status !== where.status) return { count: 0 };
        fixture.image.status = data.status;
        fixture.order.push('image');
        return { count: 1 };
      }),
    },
    agentChatMessage: {
      findUnique: vi.fn(async () => ({ ...fixture.message })),
      update: vi.fn(async ({ where }: { where: { revision?: number; leaseExpiresAt?: Date | null } }) => {
        if (fixture.failSync) throw new Error('fixture metadata persistence failure');
        if (fixture.heartbeatRace) {
          fixture.heartbeatRace = false;
          fixture.message.leaseExpiresAt = new Date('2026-10-29T00:01:00.000Z');
          fixture.order.push('heartbeat');
        }
        if (where.revision !== fixture.message.revision || where.leaseExpiresAt?.getTime() !== fixture.message.leaseExpiresAt?.getTime()) {
          fixture.casMisses += 1;
          throw Object.assign(new Error('fixture CAS conflict'), { code: 'P2025' });
        }
        fixture.message.revision += 1;
        fixture.order.push('revision');
        return { ...fixture.message };
      }),
    },
  };
  return { prisma: {
    $transaction: <T>(action: (client: typeof tx) => Promise<T>) => {
      fixture.calls += 1;
      const result = fixture.tail.then(async () => {
        const image = fixture.image ? { ...fixture.image } : null;
        const message = { ...fixture.message };
        try {
          const result = await action(tx);
          fixture.order.push('commit');
          return result;
        } catch (error) {
          fixture.image = image;
          fixture.message = message;
          fixture.order.push('rollback');
          throw error;
        }
      });
      fixture.tail = result.then(() => undefined, () => undefined);
      return result;
    },
  } };
});
vi.mock('../src/services/agent/events', () => ({ publishAgentEvent: fixture.publish }));
vi.mock('../src/utils/logger', () => ({ logger: { warn: fixture.warn } }));

import { publishGenerationState } from '../src/queue/generationEvents';
import { synchronizeAgentGeneration } from '../src/services/agent/message-state';

beforeEach(() => {
  vi.clearAllMocks();
  fixture.generation = { id: 'generation', status: 'completed', userId: 'owner' };
  fixture.image = { id: 'image', messageId: 'message', generationId: 'generation', status: 'running' };
  fixture.message = { id: 'message', role: 'assistant', userId: 'owner', status: 'completed', revision: 4, textOffset: 5, content: '原有正文', cancelRequestedAt: null, leaseExpiresAt: null };
  fixture.order = []; fixture.calls = 0; fixture.failSync = false; fixture.failNotice = false; fixture.heartbeatRace = false; fixture.casMisses = 0; fixture.tail = Promise.resolve();
  fixture.publish.mockImplementation(async () => {
    fixture.order.push('publish');
    if (fixture.failNotice) throw new Error('fixture notice failure');
  });
});

describe('Agent生图真实状态与父版本同步接线', () => {
  it('普通任务不进入Agent同步或通知', async () => {
    await publishGenerationState('generation', 'completed');
    expect(fixture.calls).toBe(0);
    expect(fixture.publish).not.toHaveBeenCalled();
  });
  it('按DB真实状态提交父revision后才publish，不信任过时running通知', async () => {
    await publishGenerationState('generation', 'running', 'message');
    expect(fixture.image?.status).toBe('completed');
    expect(fixture.message).toMatchObject({ revision: 5, content: '原有正文', textOffset: 5 });
    expect(fixture.order).toEqual(['lock', 'lock', 'image', 'revision', 'commit', 'publish']);
    expect(fixture.publish).toHaveBeenCalledWith({ type: 'generation', messageId: 'message', generationId: 'generation', status: 'completed' }, true);
  });
  it('重复及并发通知仅真实状态变化增一次父revision', async () => {
    await Promise.all([publishGenerationState('generation', 'completed', 'message'), publishGenerationState('generation', 'running', 'message')]);
    await publishGenerationState('generation', 'completed', 'message');
    expect(fixture.message.revision).toBe(5);
    expect(fixture.image?.status).toBe('completed');
    expect(fixture.publish.mock.calls.every(([notice]) => notice.status === 'completed')).toBe(true);
  });
  it('心跳仅续lease导致旧CAS落空时重读租约，父版本仍只增一次', async () => {
    fixture.message.leaseExpiresAt = new Date('2026-10-29T00:00:30.000Z');
    fixture.heartbeatRace = true;
    await publishGenerationState('generation', 'running', 'message');
    expect(fixture.casMisses).toBe(1);
    expect(fixture.message).toMatchObject({ revision: 5, content: '原有正文', textOffset: 5, leaseExpiresAt: new Date('2026-10-29T00:01:00.000Z') });
    expect(fixture.image?.status).toBe('completed');
    expect(fixture.order).toEqual(['lock', 'lock', 'image', 'heartbeat', 'revision', 'commit', 'publish']);
    await publishGenerationState('generation', 'completed', 'message');
    expect(fixture.message.revision).toBe(5);
    expect(fixture.warn).not.toHaveBeenCalled();
  });
  it('初始running时尚未关联图片正常no-op', async () => {
    fixture.image = null;
    fixture.generation.status = 'running';
    await publishGenerationState('generation', 'running', 'message');
    expect(fixture.message.revision).toBe(4);
    expect(fixture.publish).not.toHaveBeenCalled();
  });
  it('归属不一致或generation关联不符不得同步父消息', async () => {
    fixture.generation.userId = 'other';
    expect(await synchronizeAgentGeneration('message', 'generation')).toBeNull();
    fixture.generation.userId = 'owner';
    expect(await synchronizeAgentGeneration('another-message', 'generation')).toBeNull();
    expect(fixture.message.revision).toBe(4);
  });
  it('AgentChatImage终态不被running或另一失败终态回退', async () => {
    fixture.image!.status = 'completed';
    fixture.generation.status = 'running';
    await publishGenerationState('generation', 'running', 'message');
    fixture.generation.status = 'failed';
    await publishGenerationState('generation', 'failed', 'message');
    expect(fixture.image?.status).toBe('completed');
    expect(fixture.message.revision).toBe(4);
    expect(fixture.publish).not.toHaveBeenCalled();
  });
  it('同步元数据失败回滚父子状态，不伪通知且不抛回生图生命周期', async () => {
    fixture.failSync = true;
    await expect(publishGenerationState('generation', 'completed', 'message')).resolves.toBeUndefined();
    expect(fixture.image?.status).toBe('running');
    expect(fixture.message.revision).toBe(4);
    expect(fixture.generation.status).toBe('completed');
    expect(fixture.publish).not.toHaveBeenCalled();
    expect(fixture.warn).toHaveBeenCalledWith('agent_generation_sync_failed', expect.objectContaining({ errorCode: 'AGENT_GENERATION_SYNC_FAILED' }));
  });
  it('通知失败不撤销已提交同步、不改完成图状态且不重复父版本', async () => {
    fixture.failNotice = true;
    await expect(publishGenerationState('generation', 'completed', 'message')).resolves.toBeUndefined();
    expect(fixture.image?.status).toBe('completed');
    expect(fixture.generation.status).toBe('completed');
    expect(fixture.message.revision).toBe(5);
    expect(fixture.warn).toHaveBeenCalledWith('agent_generation_notice_failed', expect.objectContaining({ errorCode: 'AGENT_GENERATION_NOTICE_FAILED' }));
    fixture.failNotice = false;
    await publishGenerationState('generation', 'running', 'message');
    expect(fixture.message.revision).toBe(5);
  });
});
