import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ generate: vi.fn(), prior: vi.fn(), create: vi.fn(), query: vi.fn(), events: vi.fn(), parent: { id: 'message', sessionId: 'session', imageCount: 0, revision: 1, textOffset: 0, trace: '[]', content: '', status: 'streaming', cancelRequestedAt: null as Date | null, leaseExpiresAt: null as Date | null, createdAt: new Date() } }));
vi.mock('../src/utils/prisma', () => {
  const tx = {
    $queryRaw: mocks.query,
    agentChatSession: { findFirst: async () => ({ id: 'session' }) },
    chatAttachment: { findMany: async () => [{ id: 'file-one', size: 32, mimeType: 'image/png', kind: 'image', name: 'fixture.png' }] },
    agentChatMessage: { findUnique: mocks.prior, findFirst: async () => null, create: mocks.create },
  };
  return { prisma: {
    $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    agentChatMessage: {
      findFirst: async () => ({ id: 'message' }), findUnique: async () => ({ ...mocks.parent }),
      update: async ({ where, data }: { where: { revision: number }; data: Record<string, unknown> }) => {
        if (where.revision !== mocks.parent.revision) throw Object.assign(new Error('CAS conflict'), { code: 'P2025' });
        for (const [key, value] of Object.entries(data)) {
          const target = mocks.parent as unknown as Record<string, unknown>;
          target[key] = value && typeof value === 'object' && 'increment' in value ? Number(target[key]) + Number(value.increment) : value;
        }
        return { ...mocks.parent };
      },
    },
    agentChatImage: {
      count: async () => 1,
      upsert: async () => ({ id: 'image', generationId: null, position: 1, prompt: 'prompt', status: 'pending' }),
      update: async ({ data }: { data: Record<string, unknown> }) => ({ id: 'image', ...data, position: 1, prompt: 'prompt' }),
      updateMany: vi.fn(),
    },
  } };
});
vi.mock('../src/services/generation', () => ({ generateImage: mocks.generate }));
vi.mock('../src/services/agent/events', () => ({ publishAgentEvent: mocks.events, onAgentEvent: vi.fn(() => () => {}) }));
import { submitAgentImage } from '../src/services/agent/image-tool';
import { acceptAgentTurn } from '../src/services/agent/turn-repository';
beforeEach(() => { vi.clearAllMocks(); mocks.parent.revision = 1; mocks.parent.imageCount = 0; mocks.prior.mockResolvedValue(null); mocks.create.mockResolvedValue({ id: 'created' }); mocks.generate.mockResolvedValue({ id: 'generated', pending: true }); });
describe('durable Agent attachments', () => {
  const plan = { sessionId: 'session', userId: 'owner', text: '按参考图出图', requestId: 'request', attachmentIds: ['file-one'], resolved: { selection: 'model', model: 'test' } };
  it('connects owned attachments to the durable user message', async () => {
    await acceptAgentTurn(plan);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ role: 'user', attachments: { connect: [{ id: 'file-one', userId: 'owner' }] } }) }));
  });
  it('does not replay an idempotency key with different attachments', async () => {
    mocks.prior.mockResolvedValueOnce({ id: 'prior', content: plan.text, attachments: [{ id: 'different-file' }] });
    await expect(acceptAgentTurn(plan)).rejects.toMatchObject({ statusCode: 409 }); expect(mocks.create).not.toHaveBeenCalled();
  });
  it('passes actual reference pixels to the existing generation service', async () => {
    const sourceImage = 'data:image/png;base64,aW1hZ2UtcGl4ZWxz';
    await submitAgentImage({ messageId: 'message', position: 1, prompt: 'Create a product photo', sourceImage, provider: 'images', model: 'edit-model', ipAddress: '', userId: 'owner' });
    expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({ sourceImage, provider: 'images', model: 'edit-model', agentTurnId: 'message' }), '', 'owner', { action: 'agent' });
    expect(mocks.parent.revision).toBeGreaterThan(1);
  });
  it('passes native multi-reference sourceImages array without flattening into a collage', async () => {
    const refA = 'data:image/png;base64,cmVmQQ==';
    const refB = 'data:image/png;base64,cmVmQg==';
    await submitAgentImage({ messageId: 'message', position: 2, prompt: 'Combine both products', sourceImage: refA, sourceImages: [refA, refB], provider: 'custom-gpt', model: 'gpt-image-2.6', ipAddress: '', userId: 'owner' });
    expect(mocks.generate).toHaveBeenCalledWith(expect.objectContaining({ sourceImage: refA, sourceImages: [refA, refB], provider: 'custom-gpt', model: 'gpt-image-2.6', agentTurnId: 'message' }), '', 'owner', { action: 'agent' });
  });
});
