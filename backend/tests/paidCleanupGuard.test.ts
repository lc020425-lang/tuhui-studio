import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assertPaidRowsResolved, claimImageForHardDeletion } from '../src/services/paidCleanupGuard';
const db = { generatedImage: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() } };
beforeEach(() => { vi.resetAllMocks(); db.generatedImage.findFirst.mockResolvedValue(null); });
describe('paid cleanup preserves evidence and fails closed', () => {
  it('checks unresolved task status even if a legacy task has no journal', async () => {
    db.generatedImage.findFirst.mockResolvedValue({ id: 'legacy' });
    await expect(assertPaidRowsResolved(db as any, 'u')).rejects.toMatchObject({ statusCode: 409 });
    expect(db.generatedImage.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      userId: 'u', OR: expect.arrayContaining([{ status: { in: ['pending', 'running', 'needs_review'] } }]),
    }) }));
  });
  it('retains journals and human review after account ownership is detached', async () => {
    await assertPaidRowsResolved(db as any, 'u');
    expect(db.generatedImage.update).not.toHaveBeenCalled();
  });
  it('fails closed if the database cannot establish the outcome', async () => {
    db.generatedImage.findFirst.mockRejectedValue(Error('db unavailable'));
    await expect(assertPaidRowsResolved(db as any, 'u')).rejects.toThrow('db unavailable');
    db.generatedImage.update.mockRejectedValue(Error('missing relation'));
    await expect(claimImageForHardDeletion(db as any, 'i')).rejects.toThrow('missing relation');
  });
  it('claims only terminal work with no financial evidence, in one atomic statement', async () => {
    db.generatedImage.update.mockResolvedValue({ id: 'i' });
    await claimImageForHardDeletion(db as any, 'i');
    expect(db.generatedImage.update).toHaveBeenCalledWith(expect.objectContaining({ where: {
      id: 'i', status: { in: ['completed', 'failed', 'deleting'] }, paidDispatch: { is: null }, paidReview: { is: null },
    } }));
  });
  it('refuses the claim without changing or unlinking a paid task', async () => {
    db.generatedImage.update.mockRejectedValue({ code: 'P2025' });
    db.generatedImage.findUnique.mockResolvedValue({ id: 'paid' });
    await expect(claimImageForHardDeletion(db as any, 'paid')).rejects.toMatchObject({ statusCode: 409 });
  });
  it('returns 404 for an absent task', async () => {
    db.generatedImage.update.mockRejectedValue({ code: 'P2025' });
    db.generatedImage.findUnique.mockResolvedValue(null);
    await expect(claimImageForHardDeletion(db as any, 'missing')).rejects.toMatchObject({ statusCode: 404 });
  });
});
