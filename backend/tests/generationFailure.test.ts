import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(), updateMany: vi.fn(), findMany: vi.fn(),
  release: vi.fn(), failure: vi.fn(),
}));
vi.mock('../src/utils/prisma', () => {
  const tx = { generatedImage: { findUnique: mocks.findUnique, updateMany: mocks.updateMany } };
  return { prisma: { ...tx, generatedImage: { ...tx.generatedImage, findMany: mocks.findMany }, $transaction: (fn: any) => fn(tx) } };
});
vi.mock('../src/utils/databaseRetry', () => ({
  withSerializedDatabaseWrite: (_label: string, fn: any) => fn(),
  withDatabaseRetry: (_label: string, fn: any) => fn(),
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
import { cleanupStaleGenerations, failGeneration, recoverInterruptedGenerations } from '../src/services/generation';

describe('image failure compensation', () => {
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
  it('uses the same compensation path for cleanup and startup recovery', async () => {
    expect(await cleanupStaleGenerations()).toBe(1);
    expect(await recoverInterruptedGenerations()).toBe(1);
    expect(mocks.release).toHaveBeenCalledTimes(2);
  });
});
