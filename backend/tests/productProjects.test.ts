import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createProductProjectService, parseProjectFields, ProjectDatabase } from '../src/services/productProjects';

const table = { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() };
const db = { productProject: table, $transaction: (work: any) => work({ productProject: table }) } as ProjectDatabase;
const service = createProductProjectService(db);
const fields = { sku: 'SKU-A', name: 'A', visibility: 'private' };
const row = { ...fields, id: 'project', ownerId: 'owner', archivedAt: null, revision: 1 };
beforeEach(() => { vi.resetAllMocks(); table.findUnique.mockResolvedValue(row); });

describe('project data service', () => {
  it('never accepts forged owner or creator fields', async () => {
    await service.create({ userId: 'owner' }, { ...fields, ownerId: 'other', createdById: 'other' });
    expect(table.create).toHaveBeenCalledWith({ data: expect.objectContaining({ ownerId: 'owner', createdById: 'owner' }) });
  });
  it('does not infer member identity from an administrator', async () => {
    await expect(service.create({ adminId: 'admin' }, fields)).rejects.toThrow('member identity');
    expect(table.create).not.toHaveBeenCalled();
  });
  it('hides private projects from other members', async () => {
    await expect(service.get({ userId: 'other' }, 'project')).rejects.toThrow('not found');
    await expect(service.get({ adminId: 'admin' }, 'project')).resolves.toEqual(row);
  });
  it('prevents other members from editing internal projects', async () => {
    table.findUnique.mockResolvedValue({ ...row, visibility: 'internal' });
    await expect(service.update({ userId: 'other' }, 'project', 1, fields)).rejects.toThrow('owner');
    expect(table.updateMany).not.toHaveBeenCalled();
  });
  it('uses revision and owner predicates on writes', async () => {
    table.updateMany.mockResolvedValue({ count: 1 });
    await service.update({ userId: 'owner' }, 'project', 1, fields);
    expect(table.updateMany).toHaveBeenCalledWith({ where: { id: 'project', revision: 1, ownerId: 'owner', archivedAt: null }, data: expect.objectContaining({ revision: { increment: 1 } }) });
  });
  it('rejects races and stale revisions', async () => {
    table.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.update({ userId: 'owner' }, 'project', 1, fields)).rejects.toThrow('changed');
    await expect(service.update({ userId: 'owner' }, 'project', 0, fields)).rejects.toThrow('revision');
  });
  it('filters private records before pagination and reports hasMore', async () => {
    table.findMany.mockResolvedValue([row, row]);
    const result = await service.list({ userId: 'owner' }, 2, 1);
    expect(result.items).toHaveLength(1);
    expect(result.hasMore).toBe(true);
    expect(table.findMany).toHaveBeenCalledWith(expect.objectContaining({ skip: 1, take: 2, where: { OR: [{ ownerId: 'owner' }, { visibility: 'internal' }], archivedAt: null } }));
  });
  it('does not disclose private SKU owner in duplicate errors', async () => {
    table.create.mockRejectedValue({ code: 'P2002' });
    await expect(service.create({ userId: 'owner' }, fields)).rejects.toThrow('SKU is unavailable');
  });
  it.each([null, {}, { ...fields, visibility: 'public' }, { ...fields, productRules: [] }, { ...fields, sku: ' ' }])('validates editable fields', input => {
    expect(() => parseProjectFields(input)).toThrow();
  });
});
