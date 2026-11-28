import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlatformRepository, PlatformDatabase } from '../src/services/platformRepository';

const table = { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() };
const transaction = vi.fn(async (work: (tx: { commercePlatform: typeof table }) => Promise<unknown>) => work({ commercePlatform: table }));
const repository = createPlatformRepository({ commercePlatform: table, $transaction: transaction } as unknown as PlatformDatabase);
const data = { name: 'A', description: '', rules: '{}', sortOrder: 0, isActive: true };
beforeEach(() => {
  vi.resetAllMocks();
  transaction.mockImplementation(async (work: (tx: { commercePlatform: typeof table }) => Promise<unknown>) => work({ commercePlatform: table }));
});

describe('platform transactional persistence adapter', () => {
  it('filters disabled platforms before returning the member list', async () => {
    table.findMany.mockResolvedValue([]);
    await repository.list(true);
    expect(table.findMany).toHaveBeenCalledWith({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
  });
  it('preserves administrator visibility of disabled platforms', async () => {
    await repository.list(false);
    expect(table.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {} }));
  });
  it('creates only the validated configuration', async () => {
    await repository.create(data);
    expect(table.create).toHaveBeenCalledWith({ data });
  });
  it('updates and reads the new version inside the same transaction', async () => {
    table.updateMany.mockResolvedValue({ count: 1 });
    table.findUnique.mockResolvedValue({ id: 'a', rulesVersion: 2 });
    expect(await repository.update('a', 1, data)).toEqual({ id: 'a', rulesVersion: 2 });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(table.updateMany).toHaveBeenCalledWith({ where: { id: 'a', rulesVersion: 1 }, data: { ...data, rulesVersion: { increment: 1 } } });
    expect(table.findUnique).toHaveBeenCalledWith({ where: { id: 'a' } });
  });
  it('does not return another editors version after a stale update', async () => {
    table.updateMany.mockResolvedValue({ count: 0 });
    expect(await repository.update('a', 1, data)).toBeNull();
    expect(table.findUnique).not.toHaveBeenCalled();
  });
  it('propagates database errors so the transaction is not reported successful', async () => {
    table.updateMany.mockRejectedValue(new Error('write failed'));
    await expect(repository.update('a', 1, data)).rejects.toThrow('write failed');
    expect(table.findUnique).not.toHaveBeenCalled();
  });
});
