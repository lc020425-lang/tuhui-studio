import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  configs: vi.fn(), session: vi.fn(), sessionUpdate: vi.fn(), sessionTitle: vi.fn(),
  parent: vi.fn(), create: vi.fn(), turn: vi.fn(), fail: vi.fn(), remove: vi.fn(),
  existing: vi.fn(), generate: vi.fn(),
}));
vi.mock('../src/services/generation', () => ({ generateImage: mocks.generate }));
vi.mock('../src/utils/prisma', () => {
  const tx = {
    imageChatSession: { findFirst: mocks.session, update: mocks.sessionUpdate, updateMany: mocks.sessionTitle },
    imageChatTurn: { findFirst: mocks.parent, create: mocks.create, findUnique: mocks.turn, updateMany: mocks.fail, delete: mocks.remove },
  };
  return { prisma: { ...tx, apiConfig: { findMany: mocks.configs }, generatedImage: { findFirst: mocks.existing }, $transaction: <T>(action: (client: typeof tx) => T) => action(tx) } };
});
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { submitImageChatTurn } from '../src/services/imageChat';

const provider = 'custom-12345678';
const pending = {
  id: 'new-turn', sessionId: 'session', parentTurnId: 'parent', position: 4,
  userText: 'add a hat', referenceImages: '[]', generationId: 'generation', status: 'pending',
  modelText: '', error: '', aspectRatio: '16:9', imageSize: '2K',
  createdAt: new Date('2026-10-15T00:00:00Z'), completedAt: null,
  generation: { status: 'pending', error: '', imageUrl: '', thumbnailUrl: '', isPublic: false, accessToken: 'token' },
};
const input = { text: 'add a hat', parentTurnId: 'parent', idempotencyKey: 'send-once' };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.configs.mockResolvedValue([{ provider, displayName: 'Gemini', apiProtocol: 'gemini', models: '["gemini-3-pro-image"]', proxyUrl: null }]);
  mocks.session.mockResolvedValue({ id: 'session', userId: 'owner', provider, model: 'gemini-3-pro-image', title: '', aspectRatio: '16:9', imageSize: '2K' });
  mocks.parent.mockResolvedValueOnce({ id: 'parent', status: 'completed' }).mockResolvedValue({ position: 3 });
  mocks.create.mockResolvedValue({ id: 'new-turn' });
  mocks.turn.mockResolvedValue(pending);
  mocks.existing.mockResolvedValue(null);
  mocks.generate.mockResolvedValue({ id: 'generation', pending: true });
});

describe('image chat submission', () => {
  it('submits a selected branch through the normal quota and queue path', async () => {
    expect(await submitImageChatTurn('owner', 'session', input, '127.0.0.1')).toMatchObject({ id: 'new-turn', generationId: 'generation', status: 'pending' });
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({ parentTurnId: 'parent', position: 4, userText: 'add a hat', aspectRatio: '16:9', imageSize: '2K' });
    expect(mocks.generate).toHaveBeenCalledWith({
      prompt: 'add a hat', negPrompt: '', provider, model: 'gemini-3-pro-image', style: 'default',
      width: 2048, height: 1152, quality: 'standard', chatTurnId: 'new-turn', idempotencyKey: 'send-once',
    }, '127.0.0.1', 'owner');
    expect(mocks.sessionUpdate.mock.invocationCallOrder[0]).toBeLessThan(mocks.create.mock.invocationCallOrder[0]);
  });

  it('returns the accepted turn for a repeated key without creating or charging again', async () => {
    mocks.existing.mockResolvedValue({ imageChatTurn: pending });
    expect(await submitImageChatTurn('owner', 'session', input, '')).toMatchObject({ id: pending.id });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it('refuses to reuse an idempotency key from another session', async () => {
    mocks.existing.mockResolvedValue({ imageChatTurn: { ...pending, sessionId: 'other-session' } });
    await expect(submitImageChatTurn('owner', 'session', input, '')).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it('removes the losing turn when concurrent identical submissions return the same task', async () => {
    mocks.turn.mockResolvedValue({ ...pending, id: 'winning-turn' });
    expect(await submitImageChatTurn('owner', 'session', input, '')).toMatchObject({ id: 'winning-turn' });
    expect(mocks.remove).toHaveBeenCalledWith({ where: { id: 'new-turn' } });
  });

  it('marks an unqueued turn failed when quota validation rejects it', async () => {
    mocks.generate.mockRejectedValue(new Error('quota exhausted'));
    mocks.turn.mockResolvedValue({ ...pending, generationId: null, generation: null });
    await expect(submitImageChatTurn('owner', 'session', input, '')).rejects.toThrow('quota exhausted');
    expect(mocks.fail).toHaveBeenCalledWith({
      where: { id: 'new-turn', generationId: null, status: 'pending' },
      data: { status: 'failed', error: 'quota exhausted', completedAt: expect.any(Date) },
    });
  });

  it('keeps an accepted durable task visible after an ambiguous producer timeout', async () => {
    mocks.generate.mockRejectedValue(new Error('queue acknowledgement timed out'));
    expect(await submitImageChatTurn('owner', 'session', input, '')).toMatchObject({ id: pending.id, status: 'pending' });
    expect(mocks.fail).not.toHaveBeenCalled();
  });

  it('rejects corrupt reference image bytes before creating or charging a turn', async () => {
    await expect(submitImageChatTurn('owner', 'session', { ...input, referenceImages: ['data:image/png;base64,YQ=='] }, '')).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
  });
});
