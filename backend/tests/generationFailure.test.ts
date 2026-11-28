import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(), updateMany: vi.fn(), findMany: vi.fn(),
  release: vi.fn(), failure: vi.fn(),
  chatUpdate: vi.fn(),
}));
vi.mock('../src/utils/prisma', () => {
  const tx = { generatedImage: { findUnique: mocks.findUnique, updateMany: mocks.updateMany }, imageChatTurn: { updateMany: mocks.chatUpdate } };
  return { prisma: { ...tx, generatedImage: { ...tx.generatedImage, findMany: mocks.findMany }, $transaction: <T>(fn: (client: typeof tx) => T) => fn(tx) } };
});
vi.mock('../src/utils/databaseRetry', () => ({
  withSerializedDatabaseWrite: <T>(_label: string, fn: () => T) => fn(),
  withDatabaseRetry: <T>(_label: string, fn: () => T) => fn(),
  isTransientDatabaseError: () => false,
}));
vi.mock('../src/utils/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock('../src/utils/apiKeyCrypto', () => ({}));
vi.mock('../src/services/aiProviders', () => ({}));
vi.mock('../src/services/imageStorage', () => ({}));
vi.mock('../src/services/aiConcurrency', () => ({}));
vi.mock('../src/services/usageStats', () => ({ recordGenerationFailure: mocks.failure, recordGenerationSuccess: vi.fn() }));
vi.mock('../src/services/generationQuota', () => ({
  releaseGenerationSlot: mocks.release,
  reserveGenerationSlot: vi.fn(),
  localDayBounds: (date: Date) => ({ date: date.toISOString().slice(0, 10) }),
}));
import { failGeneration } from '../src/services/generation';

describe('image failure compensation', () => {
  it('marks a linked chat turn failed in the same quota compensation transaction', async () => {
    mocks.findUnique.mockResolvedValue({ status: 'running', userId: 'test-user', provider: 'test-provider', createdAt, imageChatTurn: { id: 'turn' } });
    expect(await failGeneration('chat-task', 'upstream unavailable')).toBe(true);
    expect(mocks.chatUpdate).toHaveBeenCalledWith({
      where: { generationId: 'chat-task', status: { in: ['pending', 'running'] } },
      data: { status: 'failed', error: 'upstream unavailable', completedAt: expect.any(Date) },
    });
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  const createdAt = new Date('2026-08-31T12:00:00Z');
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findUnique.mockResolvedValue({ status: 'running', userId: 'test-user', provider: 'test-provider', createdAt });
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.findMany.mockResolvedValue([{ id: 'test-task' }]);
  });
  it('refunds the reservation date rather than the failure date', async () => {
    expect(await failGeneration('test-task', 'test failure')).toBe(true);
    expect(mocks.release).toHaveBeenCalledWith(expect.anything(), 'test-user', createdAt);
  });
  it('refunds the global slot of a retained task after its owner account was deleted, exactly once', async () => {
    const retained = { status: 'running', userId: null, provider: 'test-provider', createdAt };
    mocks.findUnique.mockImplementation(async () => retained);
    mocks.updateMany.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      Object.assign(retained, data);
      return { count: 1 };
    });
    expect(await failGeneration('retained-task', 'provider failed after account deletion')).toBe(true);
    expect(await failGeneration('retained-task', 'duplicate failure')).toBe(false);
    expect(mocks.release).toHaveBeenCalledExactlyOnceWith(expect.anything(), null, createdAt);
    expect(mocks.failure).toHaveBeenCalledTimes(1);
  });
  it('does not compensate an already terminal task', async () => {
    mocks.findUnique.mockResolvedValue({ status: 'failed' });
    expect(await failGeneration('test-task', 'again')).toBe(false);
    expect(mocks.release).not.toHaveBeenCalled();
  });
  it('does not compensate when another transition wins', async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 });
    expect(await failGeneration('test-task', 'late failure')).toBe(false);
    expect(mocks.release).not.toHaveBeenCalled();
    expect(mocks.failure).not.toHaveBeenCalled();
  });
  it('fences reconciliation against an attempt claimed after its queue snapshot', async () => {
    mocks.updateMany.mockImplementation(async ({ where }: { where: { attempts?: number } }) => ({ count: where.attempts === 3 ? 0 : 1 }));
    expect(await failGeneration('test-task', 'reconciliation', {}, { expectedAttempts: 3 })).toBe(false);
    expect(mocks.release).not.toHaveBeenCalled();
  });
  it('never refunds an in-flight attempt after an ambiguous producer timeout', async () => {
    mocks.updateMany.mockImplementation(async ({ where }: { where: { status?: string; attempts?: number } }) => ({ count: where.status === 'pending' && where.attempts === 0 ? 0 : 1 }));
    expect(await failGeneration('test-task', 'enqueue timeout', {}, { onlyUnstarted: true })).toBe(false);
    expect(mocks.release).not.toHaveBeenCalled();
  });
  it('rechecks failed-job ownership inside the compensation transaction', async () => {
    expect(await failGeneration('test-task', 'old failure', {}, { canFail: async () => false })).toBe(false);
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.release).not.toHaveBeenCalled();
  });
  it('keeps phase timings when a failed attempt overwrites diagnostics', async () => {
    mocks.findUnique.mockResolvedValue({
      status: 'running', userId: 'test-user', provider: 'test-provider', createdAt, attempts: 2,
      diagnostics: JSON.stringify({ phase: 'generate', attempt: 2, phaseStartedAt: 10, timings: { request: 400, generate: 1200 }, error_type: 'stale' }),
    });
    expect(await failGeneration('test-task', 'upstream busy', { error_type: 'provider', retryable: false })).toBe(true);
    expect(JSON.parse(mocks.updateMany.mock.calls[0][0].data.diagnostics)).toEqual({
      phase: 'generate',
      attempt: 2,
      phaseStartedAt: 10,
      timings: { request: 400, generate: 1200 },
      error_type: 'provider',
      retryable: false,
    });
    expect(mocks.updateMany.mock.calls[0][0].data.jobPayload).toBe('{}');
  });
});
