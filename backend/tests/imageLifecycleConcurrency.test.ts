import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = {
  id: string;
  userId: string;
  status: string;
  lifecycle: string;
  galleryGroupId: string | null;
  keptAt: Date | null;
  discardedAt: Date | null;
  createdAt: Date;
  imageUrl: string;
  thumbnailUrl: string;
  storageDir: string;
  isPublic: boolean;
};

type WhereFilter = Record<string, unknown>;
type WriteArgs = { where?: WhereFilter; data: Partial<Row> };

const fixture = vi.hoisted(() => ({
  rows: [] as Row[],
  files: new Set<string>(),
  afterRead: undefined as undefined | ((transaction: boolean) => Promise<void>),
  beforeWrite: undefined as undefined | ((args: WriteArgs, transaction: boolean) => Promise<void>),
  onRemove: undefined as undefined | ((urls: string[]) => Promise<{ failedPaths: string[] } | void>),
  removals: [] as string[][],
}));

function matches(row: Row, where?: WhereFilter): boolean {
  return Object.entries(where || {}).every(([key, value]) => {
    if (key === 'OR') return (value as WhereFilter[]).some(part => matches(row, part));
    if (key === 'AND') return (value as WhereFilter[]).every(part => matches(row, part));
    const actual = row[key as keyof Row];
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      const cond = value as { in?: unknown[]; not?: unknown; lt?: unknown };
      if ('in' in cond && !cond.in?.includes(actual)) return false;
      if ('not' in cond && actual === cond.not) return false;
      if ('lt' in cond && !(Number(actual) < Number(cond.lt))) return false;
      return true;
    }
    return actual === value;
  });
}

// The fake database evaluates predicates against current rows. Transaction writes
// are individually undone on failure; independent interleaved writes are retained.
function client(transaction = false, undo: Array<() => void> = []) {
  const generatedImage = {
    findMany: vi.fn(async ({ where }: { where?: WhereFilter }) => {
      const snapshot = structuredClone(fixture.rows.filter(row => matches(row, where)));
      const hook = fixture.afterRead;
      if (hook) { fixture.afterRead = undefined; await hook(transaction); }
      return snapshot;
    }),
    updateMany: vi.fn(async (args: WriteArgs) => {
      await fixture.beforeWrite?.(args, transaction);
      const rows = fixture.rows.filter(row => matches(row, args.where));
      for (const row of rows) {
        const before = structuredClone(row);
        Object.assign(row, args.data);
        if (transaction) undo.push(() => Object.assign(row, before));
      }
      return { count: rows.length };
    }),
    update: vi.fn(async (args: WriteArgs) => {
      await fixture.beforeWrite?.(args, transaction);
      const row = fixture.rows.find(item => matches(item, args.where));
      if (!row) throw Object.assign(new Error('Missing row'), { code: 'P2025' });
      const before = structuredClone(row);
      Object.assign(row, args.data);
      if (transaction) undo.push(() => Object.assign(row, before));
      return structuredClone(row);
    }),
    count: vi.fn(async ({ where }: { where?: WhereFilter }) => fixture.rows.filter(row => matches(row, where)).length),
    findFirst: vi.fn(async ({ where, orderBy }: { where?: WhereFilter; orderBy: { createdAt?: 'asc' | 'desc' } }) => {
      const rows = fixture.rows.filter(row => matches(row, where))
        .sort((left, right) => Number(left.createdAt) - Number(right.createdAt));
      return structuredClone((orderBy.createdAt === 'desc' ? rows.at(-1) : rows[0]) || null);
    }),
  };
  return { generatedImage };
}

vi.mock('../src/utils/prisma', () => ({
  prisma: {
    get generatedImage() { return client().generatedImage; },
    $transaction: async (work: (tx: ReturnType<typeof client>) => Promise<unknown>) => {
      const undo: Array<() => void> = [];
      try { return await work(client(true, undo)); }
      catch (error) { for (const restore of undo.reverse()) restore(); throw error; }
    },
  },
}));

vi.mock('../src/services/imageStorage', () => ({
  resolveImageStorageDirectory: async () => '/fixture/uploads',
  getImageStorage: () => ({
    remove: async (urls: string[]) => {
      fixture.removals.push([...urls]);
      const result = await fixture.onRemove?.(urls);
      if (result) return result;
      urls.forEach(url => fixture.files.delete(url));
      return { failedPaths: [] };
    },
  }),
}));

import { cleanupWasteImages, previewWasteImages, setImagesKept } from '../src/services/imageLifecycle';

const now = Date.parse('2026-10-26T09:00:00.000Z');

function image(id: string, patch: Partial<Row> = {}): Row {
  return {
    id, userId: 'owner', status: 'completed', lifecycle: 'active', galleryGroupId: null,
    keptAt: null, discardedAt: null, createdAt: new Date(now - 600_000),
    imageUrl: `/uploads/${id}.png`, thumbnailUrl: `/uploads/thumbnails/${id}.webp`,
    storageDir: '/fixture/uploads', isPublic: true, ...patch,
  };
}

beforeEach(() => {
  fixture.rows = [image('one')];
  fixture.files = new Set(fixture.rows.flatMap(row => [row.imageUrl, row.thumbnailUrl]));
  fixture.afterRead = undefined;
  fixture.beforeWrite = undefined;
  fixture.onRemove = undefined;
  fixture.removals = [];
});

describe('image cleanup and retention concurrency', () => {
  it.each(['saved', 'grouped'])('preserves files when an image is %s after cleanup selection', async action => {
    fixture.afterRead = async transaction => {
      expect(transaction).toBe(false);
      if (action === 'saved') await setImagesKept('owner', ['one'], true);
      else Object.assign(fixture.rows[0], { lifecycle: 'kept', galleryGroupId: 'group', keptAt: new Date(now) });
    };
    const result = await cleanupWasteImages(now);
    expect(result).toMatchObject({ discarded: 0, skipped: 1, failed: 0 });
    expect(fixture.rows[0].lifecycle).toBe('kept');
    expect(fixture.files.size).toBe(2);
    expect(fixture.removals).toHaveLength(0);
  });

  it('commits the unavailable claim before deleting files and rejects a late save', async () => {
    fixture.onRemove = async () => {
      expect(fixture.rows[0]).toMatchObject({ lifecycle: 'discarded', isPublic: false });
      expect(fixture.rows[0].imageUrl).toBe('/uploads/one.png');
      await expect(setImagesKept('owner', ['one'], true)).rejects.toMatchObject({ statusCode: 409 });
    };
    expect(await cleanupWasteImages(now)).toMatchObject({ discarded: 1, failed: 0 });
    expect(fixture.files.size).toBe(0);
    expect(fixture.rows[0]).toMatchObject({ lifecycle: 'discarded', imageUrl: '', thumbnailUrl: '' });
  });

  it('never revives a discarded row from a stale save read', async () => {
    fixture.afterRead = async transaction => {
      expect(transaction).toBe(true);
      expect(await cleanupWasteImages(now)).toMatchObject({ discarded: 1 });
    };
    await expect(setImagesKept('owner', ['one'], true)).rejects.toMatchObject({ statusCode: 409 });
    expect(fixture.rows[0]).toMatchObject({ lifecycle: 'discarded', imageUrl: '', thumbnailUrl: '' });
    expect(fixture.files.size).toBe(0);
  });

  it('does not unsave an image grouped after the save-state read', async () => {
    fixture.rows[0].lifecycle = 'kept';
    fixture.afterRead = async () => { fixture.rows[0].galleryGroupId = 'new-group'; };
    await expect(setImagesKept('owner', ['one'], false)).rejects.toMatchObject({ statusCode: 409 });
    expect(fixture.rows[0]).toMatchObject({ lifecycle: 'kept', galleryGroupId: 'new-group' });
  });

  it('retains cleanup URLs on partial filesystem failure and retries only the tombstone', async () => {
    fixture.onRemove = async urls => {
      fixture.files.delete(urls[0]);
      return { failedPaths: [urls[1]] };
    };
    expect(await cleanupWasteImages(now)).toMatchObject({ discarded: 0, failed: 1 });
    expect(fixture.rows[0]).toMatchObject({ lifecycle: 'discarded', imageUrl: '/uploads/one.png' });
    const originalClaimTime = fixture.rows[0].discardedAt;
    expect(await previewWasteImages(now)).toMatchObject({ eligibleCount: 1 });
    await expect(setImagesKept('owner', ['one'], true)).rejects.toMatchObject({ statusCode: 409 });
    fixture.onRemove = undefined;
    expect(await cleanupWasteImages(now + 60_000)).toMatchObject({ discarded: 1, failed: 0 });
    expect(fixture.rows[0].discardedAt).toEqual(originalClaimTime);
    expect(fixture.rows[0]).toMatchObject({ imageUrl: '', thumbnailUrl: '' });
    expect(fixture.files.size).toBe(0);
    expect(await cleanupWasteImages(now + 120_000)).toMatchObject({ scanned: 0 });
  });

  it('retries after final database clearing fails without offering deleted bytes as saved', async () => {
    fixture.beforeWrite = async ({ data }) => {
      if (data.imageUrl === '') throw new Error('Database unavailable after file removal');
    };
    expect(await cleanupWasteImages(now)).toMatchObject({ failed: 1 });
    expect(fixture.files.size).toBe(0);
    expect(fixture.rows[0]).toMatchObject({ lifecycle: 'discarded', imageUrl: '/uploads/one.png' });
    fixture.beforeWrite = undefined;
    expect(await cleanupWasteImages(now)).toMatchObject({ discarded: 1, failed: 0 });
    expect(fixture.rows[0].imageUrl).toBe('');
  });

  it('does not touch files when the database claim fails', async () => {
    fixture.beforeWrite = async () => { throw new Error('Database unavailable'); };
    expect(await cleanupWasteImages(now)).toMatchObject({ failed: 1, discarded: 0 });
    expect(fixture.files.size).toBe(2);
    expect(fixture.rows[0].lifecycle).toBe('active');
    expect(fixture.removals).toHaveLength(0);
  });
});

describe('batch saved-state changes', () => {
  it('rejects the entire batch before saving a valid image when another image is unavailable', async () => {
    fixture.rows.push(image('two', { status: 'running' }));
    await expect(setImagesKept('owner', ['one', 'two'], true)).rejects.toMatchObject({ statusCode: 409 });
    expect(fixture.rows[0].lifecycle).toBe('active');
  });

  it('rolls back earlier saved-state writes when a later item fails', async () => {
    fixture.rows.push(image('two'));
    fixture.beforeWrite = async ({ where }, transaction) => {
      if (transaction && where.id === 'two') throw new Error('Second write failed');
    };
    await expect(setImagesKept('owner', ['one', 'two'], true)).rejects.toThrow('Second write failed');
    expect(fixture.rows.map(row => row.lifecycle)).toEqual(['active', 'active']);
  });

  it('preserves an existing save timestamp and deduplicates image IDs', async () => {
    const keptAt = new Date(now - 1000);
    Object.assign(fixture.rows[0], { lifecycle: 'kept', keptAt });
    expect(await setImagesKept('owner', ['one', 'one'], true)).toEqual([
      { id: 'one', kept: true, lifecycle: 'kept', keptAt },
    ]);
  });

  it('never changes another owner’s image', async () => {
    fixture.rows[0].userId = 'another-owner';
    await expect(setImagesKept('owner', ['one'], true)).rejects.toMatchObject({ statusCode: 404 });
    expect(fixture.rows[0].lifecycle).toBe('active');
  });
});
