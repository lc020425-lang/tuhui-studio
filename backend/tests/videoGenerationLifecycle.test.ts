import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ release: vi.fn(), transaction: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() }));
vi.mock('../src/utils/prisma', () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock('../src/utils/databaseRetry', () => ({ withDatabaseRetry: async (_label: string, action: () => Promise<unknown>) => action() }));
vi.mock('../src/services/generationQuota', () => ({ releaseGenerationSlot: mocks.release }));
import { failVideoGeneration } from '../src/services/videoGenerationLifecycle';
beforeEach(() => {
  vi.resetAllMocks();
  mocks.transaction.mockImplementation(async (action: (tx: unknown) => Promise<unknown>) => action({ generatedVideo: { findFirst: mocks.findFirst, findUnique: mocks.findUnique, updateMany: mocks.updateMany } }));
  mocks.findFirst.mockResolvedValue({ status: 'queued', acceptanceState: 'accepted', userId: 'user-1', createdAt: new Date('2026-09-21T01:00:00Z') });
  mocks.findUnique.mockResolvedValue({ id: 'video-1', status: 'failed' });
  mocks.updateMany.mockResolvedValue({ count: 1 });
});
describe('video generation compensation', () => {
  it('fails a queued video and refunds its creation-day quota once', async () => {
    await expect(failVideoGeneration('video-1', 'provider rejected', {}, { userId: 'user-1', definitive: true })).resolves.toMatchObject({ id: 'video-1', status: 'failed' });
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: 'video-1', userId: 'user-1', status: 'queued' },
      data: { status: 'failed', acceptanceState: 'rejected', error: 'provider rejected', completedAt: expect.any(Date) },
    });
    expect(mocks.release).toHaveBeenCalledWith(expect.anything(), 'user-1', new Date('2026-09-21T01:00:00Z'));
  });
  it('does not refund a task that is already terminal', async () => {
    mocks.findFirst.mockResolvedValue({ status: 'failed', acceptanceState: 'rejected', userId: 'user-1', createdAt: new Date() });
    await expect(failVideoGeneration('video-1', 'late failure')).resolves.toBeNull();
    expect(mocks.updateMany).not.toHaveBeenCalled(); expect(mocks.release).not.toHaveBeenCalled();
  });
  it('受理未知不被当作明确拒绝而退款', async () => {
    mocks.findFirst.mockResolvedValue({ status: 'queued', acceptanceState: 'unknown_acceptance', userId: 'user-1', createdAt: new Date() });
    await expect(failVideoGeneration('video-1', 'unable to query')).resolves.toBeNull();
    expect(mocks.updateMany).not.toHaveBeenCalled(); expect(mocks.release).not.toHaveBeenCalled();
  });
});
