import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  secret: 'gallery-http-fixture-not-a-deployment-secret',
  db: {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    admin: { findUnique: vi.fn() },
    apiConfig: { findMany: vi.fn() },
    generatedImage: {
      findMany: vi.fn(), groupBy: vi.fn(), count: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(),
      delete: vi.fn(), deleteMany: vi.fn(),
    },
    generatedVideo: { findMany: vi.fn(), groupBy: vi.fn(), count: vi.fn(), findFirst: vi.fn() },
    galleryGroup: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    galleryFavorite: { findUnique: vi.fn(), create: vi.fn(), delete: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('../src/utils/prisma', () => ({ prisma: mocks.db }));
vi.mock('../src/config/environment', () => ({ getJwtSecret: () => mocks.secret }));
vi.mock('../src/services/imageStorage', () => ({}));
// Rate limiting is unrelated to these authorization tests; no sockets or real database are used.
vi.mock('express-rate-limit', () => ({
  default: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import { galleryRouter, galleryWindowStart } from '../src/routes/gallery';
import { isValidVideoAccessToken } from '../src/services/videoAccess';

type Row = Record<string, unknown>;
const ownerId = '10000000-0000-4000-8000-000000000001';
const otherId = '10000000-0000-4000-8000-000000000002';
const imageId = (number: number) => `20000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const videoId = (number: number) => `40000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const groupId = '30000000-0000-4000-8000-000000000001';
const privateGroupId = '30000000-0000-4000-8000-000000000002';
const oldDate = new Date('2000-01-01T12:00:00.000Z');
let users: Row[];
let images: Row[];
let videos: Row[];
let groups: Row[];

function image(number: number, overrides: Row = {}): Row {
  return {
    id: imageId(number), userId: ownerId, status: 'completed', lifecycle: 'kept',
    prompt: 'saved portrait', style: 'realistic', width: 1024, height: 1024,
    provider: 'fixture', createdAt: new Date(), keptAt: new Date(), galleryGroupId: null,
    isPublic: false, accessToken: 'fixture-access-token', tags: 'internal tags',
    imageUrl: `/images/${imageId(number)}.png`,
    thumbnailUrl: `/images/${imageId(number)}.webp?size=small`,
    user: { username: 'Owner' }, favorites: [],
    ...overrides,
  };
}

function video(number: number, overrides: Row = {}): Row {
  return {
    id: videoId(number), userId: ownerId, status: 'completed',
    prompt: 'moving portrait', provider: 'fixture', model: 'fixture-video',
    width: 1152, height: 768, numFrames: 121, frameRate: 24, createdAt: new Date(),
    videoUrl: `/videos/${videoId(number)}.mp4`, user: { username: 'Owner' },
    negativePrompt: 'internal negative prompt', remoteTaskId: 'internal-remote-task',
    remoteVideoId: 'internal-remote-video', storageDir: '/internal/video-storage',
    error: 'internal provider error', apiKey: 'internal-provider-credential',
    sourceImageUrl: '/private-source.png', keyframeUrls: '["/private-frame.png"]',
    ...overrides,
  };
}

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'AND') return value.every((entry: Row) => matches(row, entry));
    if (key === 'OR') return value.some((entry: Row) => matches(row, entry));
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if ('in' in value) return value.in.includes(row[key]);
      if ('not' in value) return !matches(row, { [key]: value.not });
      if ('contains' in value) return row[key].includes(value.contains);
      if ('gte' in value && !(row[key] >= value.gte)) return false;
      if ('gt' in value && !(row[key] > value.gt)) return false;
      if ('lte' in value && !(row[key] <= value.lte)) return false;
      if ('lt' in value && !(row[key] < value.lt)) return false;
      if (['gte', 'gt', 'lte', 'lt'].some(operator => operator in value)) return true;
      if ('some' in value) return row[key].some((entry: Row) => matches(entry, value.some));
      throw new Error(`Unsupported fixture predicate: ${key}`);
    }
    return value instanceof Date && row[key] instanceof Date ? row[key].getTime() === value.getTime() : row[key] === value;
  });
}

function projected(row: Row | undefined, select?: Row): Row | null {
  if (!row) return null;
  if (!select) return { ...row };
  return Object.fromEntries(Object.entries(select).filter(([, value]) => value).map(([key, value]) => [
    key,
    value === true ? row[key] : Array.isArray(row[key])
      ? row[key].filter((entry: Row) => matches(entry, value.where)).map((entry: Row) => projected(entry, value.select))
      : projected(row[key], value.select),
  ]));
}

function selected(rows: Row[], args: Row): Array<Row | null> {
  const order = Array.isArray(args.orderBy) ? args.orderBy : args.orderBy ? [args.orderBy] : [];
  const matching = rows.filter(row => matches(row, args.where)).sort((left, right) => {
    for (const entry of order) {
      const [key, direction] = Object.entries(entry)[0];
      const comparison = left[key] < right[key] ? -1 : left[key] > right[key] ? 1 : 0;
      if (comparison) return direction === 'desc' ? -comparison : comparison;
    }
    return 0;
  });
  const anchor = args.cursor ? matching.findIndex(row => row.id === args.cursor.id) : 0;
  if (anchor < 0) return [];
  const start = anchor + (args.skip || 0);
  return matching.slice(start, args.take === undefined ? undefined : start + args.take)
    .map(row => projected(row, args.select));
}

// Follow accountRegression's socket-free HTTP dispatch convention, with real JWT/auth/validators.
function dispatch(method: string, url: string, caller: string | null = ownerId, body: Row = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const token = caller ? jwt.sign({ userId: caller, tokenVersion: 0, tokenType: 'user' }, mocks.secret) : undefined;
    const req = {
      method, url, originalUrl: url, body, params: {},
      query: Object.fromEntries(new URL(url, 'http://gallery.test').searchParams),
      headers: token ? { authorization: `Bearer ${token}` } : {}, ip: '127.0.0.1',
    };
    const res = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      json(value: unknown) { resolve({ status: this.statusCode, body: JSON.parse(JSON.stringify(value)) as Record<string, unknown> }); return this; },
    };
    (galleryRouter as unknown as { handle: (r: unknown, s: unknown, next: (err?: Error & { statusCode?: number }) => void) => void }).handle(req, res, (error) => {
      if (error) res.status(error.statusCode || 500).json({ error: error.message });
      else reject(new Error(`No route handled ${method} ${url}`));
    });
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  users = [ownerId, otherId].map(id => ({
    id, username: id === ownerId ? 'Owner' : 'Other', tokenVersion: 0, isActive: true, canUseWorkspace: true, canUseGallery: true,
  }));
  const keptAt = new Date();
  images = [
    image(1, { keptAt, favorites: [{ id: 'own-favorite', visitorId: ownerId }] }),
    image(2, { keptAt, createdAt: oldDate, galleryGroupId: groupId, favorites: [{ id: 'other-favorite', visitorId: otherId }] }),
    image(3, { userId: otherId }),
    image(4, { isPublic: true, createdAt: oldDate, keptAt: new Date(keptAt.getTime() - 60_000) }),
    image(5, { lifecycle: 'active', keptAt: null }),
    image(6, { lifecycle: 'discarded', keptAt: null }),
    image(7, { status: 'failed' }),
    image(8, { status: 'pending' }),
    image(9, { userId: null }),
  ];
  videos = [
    video(1),
    video(2, { createdAt: oldDate }),
    video(3, { userId: otherId, user: { username: 'Other' } }),
    video(4, { status: 'queued' }),
    video(5, { status: 'in_progress' }),
    video(6, { status: 'failed' }),
    video(7, { videoUrl: '' }),
  ];
  groups = [];
  mocks.db.user.findUnique.mockImplementation(async ({ where }) => users.find(user => user.id === where.id) || null);
  mocks.db.user.findMany.mockImplementation(async args => selected(users, args));
  mocks.db.apiConfig.findMany.mockResolvedValue([]);
  mocks.db.generatedImage.groupBy.mockImplementation(async ({ by, where }) => {
    const filtered = images.filter(row => matches(row, where));
    if (Array.isArray(by) && by.includes('provider') && by.includes('model')) {
      const counts = new Map<string, { provider: string; model: string; count: number }>();
      for (const item of filtered) {
        const key = `${item.provider || ''}::${item.model || ''}`;
        const existing = counts.get(key) || { provider: item.provider || '', model: item.model || '', count: 0 };
        existing.count += 1;
        counts.set(key, existing);
      }
      return [...counts.values()].map(entry => ({ provider: entry.provider, model: entry.model, _count: { _all: entry.count } }));
    }
    const counts = new Map<string | null, number>();
    for (const item of filtered) counts.set(item.userId, (counts.get(item.userId) || 0) + 1);
    return [...counts].map(([userId, count]) => ({ userId, _count: { _all: count } }));
  });
  mocks.db.generatedImage.findMany.mockImplementation(async args => selected(images, args));
  mocks.db.generatedImage.count.mockImplementation(async ({ where }) => images.filter(row => matches(row, where)).length);
  mocks.db.generatedImage.findFirst.mockImplementation(async ({ where, select }) => projected(images.find(row => matches(row, where)), select));
  mocks.db.generatedImage.updateMany.mockImplementation(async ({ where, data }) => {
    const matching = images.filter(row => matches(row, where));
    matching.forEach(row => Object.assign(row, data));
    return { count: matching.length };
  });
  mocks.db.generatedVideo.groupBy.mockImplementation(async ({ by, where }) => {
    const filtered = videos.filter(row => matches(row, where));
    if (Array.isArray(by) && by.includes('provider') && by.includes('model')) {
      const counts = new Map<string, { provider: string; model: string; count: number }>();
      for (const item of filtered) {
        const key = `${item.provider || ''}::${item.model || ''}`;
        const existing = counts.get(key) || { provider: item.provider || '', model: item.model || '', count: 0 };
        existing.count += 1;
        counts.set(key, existing);
      }
      return [...counts.values()].map(entry => ({ provider: entry.provider, model: entry.model, _count: { _all: entry.count } }));
    }
    const counts = new Map<string, number>();
    for (const item of filtered) counts.set(item.userId, (counts.get(item.userId) || 0) + 1);
    return [...counts].map(([userId, count]) => ({ userId, _count: { _all: count } }));
  });
  mocks.db.generatedVideo.findMany.mockImplementation(async args => selected(videos, args));
  mocks.db.generatedVideo.count.mockImplementation(async ({ where }) => videos.filter(row => matches(row, where)).length);
  mocks.db.generatedVideo.findFirst.mockImplementation(async ({ where, select }) => projected(videos.find(row => matches(row, where)), select));
  mocks.db.galleryGroup.findMany.mockImplementation(async args => groups.map(group => ({
    ...group, images: images.filter(row => row.galleryGroupId === group.id),
  })).filter(group => matches(group, args.where)).map(group => ({
    ...group, images: selected(group.images, args.include.images),
  })));
  mocks.db.galleryGroup.findFirst.mockImplementation(async ({ where, select }) => projected(groups.find(row => matches(row, where)), select));
  mocks.db.galleryGroup.create.mockImplementation(async ({ data }) => {
    const group = { ...data, createdAt: new Date(), updatedAt: new Date() };
    groups.push(group);
    return { ...group };
  });
  mocks.db.galleryGroup.update.mockImplementation(async ({ where, data }) => {
    const group = groups.find(row => matches(row, where))!;
    Object.assign(group, data);
    return { ...group };
  });
  mocks.db.galleryGroup.delete.mockImplementation(async ({ where }) => {
    groups = groups.filter(row => !matches(row, where));
    return { id: where.id };
  });
  mocks.db.galleryFavorite.findUnique.mockResolvedValue(null);
  mocks.db.galleryFavorite.create.mockResolvedValue({ id: 'new-favorite' });
  mocks.db.$transaction.mockImplementation(async action => typeof action === 'function' ? action(mocks.db) : Promise.all(action));
});

describe('galleryWindowStart', () => {
  it('keeps the last 7 local calendar days including today', () => {
    const now = new Date('2026-08-27T15:30:00');
    const start = galleryWindowStart(now);
    expect(start.getFullYear()).toBe(2026);
    expect(start.getMonth()).toBe(7);
    expect(start.getDate()).toBe(21);
    expect(start.getHours()).toBe(0);
    expect(start.getMinutes()).toBe(0);
  });

  it('crosses month boundaries without changing the supplied date', () => {
    const now = new Date(2026, 0, 3, 15, 30, 45, 123);
    const original = now.getTime();
    expect(galleryWindowStart(now)).toEqual(new Date(2025, 11, 28));
    expect(now.getTime()).toBe(original);
  });
});

describe('GET /api/gallery/assets', () => {
  const ownedKeptWhere = { userId: ownerId, status: 'completed', lifecycle: 'kept' };

  it('本人kept资产对过滤取交集且保留旧图与分组图', async () => {
    const filtered = await dispatch('GET', '/assets?lifecycle=active');
    expect(filtered.body.items).toEqual([]);
    mocks.db.generatedImage.findMany.mockClear();
    mocks.db.generatedImage.count.mockClear();
    const response = await dispatch('GET', `/assets?mine=false&favorite=false&userId=${otherId}&status=pending&isPublic=true&galleryGroupId=null&page=999`);
    expect(response.status).toBe(200);
    expect(response.body.items.map((item: Row) => item.id)).toEqual([imageId(1), imageId(4), imageId(2)]);
    expect(response.body).toMatchObject({ total: 3, nextCursor: null });
    expect(Object.keys(response.body).sort()).toEqual(['items', 'nextCursor', 'total']);
    const args = mocks.db.generatedImage.findMany.mock.calls[0][0];
    expect(args.where).toEqual({ AND: [{ ...ownedKeptWhere, AND: [{}] }, {}] });
    expect(args.where.AND[0]).not.toHaveProperty('createdAt');
    expect(args.where.AND[0]).not.toHaveProperty('galleryGroupId');
    expect(args.where.AND[0]).not.toHaveProperty('isPublic');
    expect(args).toMatchObject({ take: 21, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    expect(mocks.db.generatedImage.count).toHaveBeenCalledWith({ where: { ...ownedKeptWhere, AND: [{}] } });
    expect(mocks.db.generatedImage.updateMany).not.toHaveBeenCalled();
  });

  it('filters retained assets by the current user favorite relation', async () => {
    images.push(image(10, { userId: otherId, favorites: [{ id: 'foreign-image-favorite', visitorId: ownerId }] }));
    const response = await dispatch('GET', '/assets?favorite=true');
    expect(response.status).toBe(200);
    expect(response.body.items.map((item: Row) => item.id)).toEqual([imageId(1)]);
    expect(response.body.total).toBe(1);
    expect(response.body.items.every((item: Row) => item.isFavorite && item.userId === ownerId)).toBe(true);
  });

  it('keeps favorite filtering in totals and subsequent pages of retained assets', async () => {
    images.find(row => row.id === imageId(4))!.favorites = [{ id: 'second-own-favorite', visitorId: ownerId }];
    const first = await dispatch('GET', '/assets?favorite=true&limit=1');
    expect(first.body.total).toBe(2);
    expect(first.body.items.map((item: Row) => item.id)).toEqual([imageId(1)]);
    const second = await dispatch('GET', '/assets?favorite=true&limit=1&cursor=' + first.body.nextCursor);
    expect(second.body.items.map((item: Row) => item.id)).toEqual([imageId(4)]);
    expect(second.body.total).toBe(2);
    expect(second.body.nextCursor).toBeNull();
  });

  it('does not filter favorites when false is supplied', async () => {
    const response = await dispatch('GET', '/assets?favorite=false');
    expect(response.status).toBe(200);
    expect(response.body.total).toBe(3);
  });

  it('uses the gallery shape and signed URLs without exposing the accessToken field', async () => {
    const response = await dispatch('GET', '/assets');
    const grouped = response.body.items.find((item: Row) => item.id === imageId(2));
    expect(grouped).toMatchObject({
      id: imageId(2), userId: ownerId, ownerName: 'Owner', isMine: true, kept: true,
      lifecycle: 'kept', galleryGroupId: groupId, createdAt: oldDate.toISOString(), isFavorite: false,
      imageUrl: `/images/${imageId(2)}.png?access_token=fixture-access-token`,
      thumbnailUrl: `/images/${imageId(2)}.webp?size=small&access_token=fixture-access-token`,
    });
    expect(response.body.items.find((item: Row) => item.id === imageId(1)).isFavorite).toBe(true);
    expect(response.body.items.find((item: Row) => item.id === imageId(4)).imageUrl).toBe(`/images/${imageId(4)}.png`);
    for (const item of response.body.items) {
      for (const field of ['accessToken', 'isPublic', 'favorites', 'tags', 'user']) expect(item).not.toHaveProperty(field);
    }
    expect(mocks.db.generatedImage.findMany.mock.calls[0][0].select).toMatchObject({
      accessToken: true, favorites: { where: { visitorId: ownerId }, select: { id: true } },
    });
  });

  it('allows workspace-only users before the public-gallery gate, but requires workspace permission', async () => {
    users[0].canUseGallery = false;
    expect((await dispatch('GET', '/assets')).status).toBe(200);
    expect((await dispatch('GET', '/')).status).toBe(403);
    users[0].canUseWorkspace = false;
    users[0].canUseGallery = true;
    expect((await dispatch('GET', '/assets')).status).toBe(403);
    expect(mocks.db.generatedImage.findMany).toHaveBeenCalledTimes(1);
  });

  it('denies anonymous, inactive and unknown users before any image query', async () => {
    expect((await dispatch('GET', '/assets', null)).status).toBe(401);
    users[0].isActive = false;
    expect((await dispatch('GET', '/assets')).status).toBe(401);
    expect((await dispatch('GET', '/assets', imageId(99))).status).toBe(401);
    expect(mocks.db.generatedImage.findMany).not.toHaveBeenCalled();
    expect(mocks.db.generatedImage.count).not.toHaveBeenCalled();
  });

  it('提示词过滤与createdAt/id稳定游标分页保持本人范围', async () => {
    const first = await dispatch('GET', '/assets?limit=1&search=%20portrait%20');
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ items: [{ id: imageId(1) }], total: 3 });
    expect(JSON.parse(Buffer.from(first.body.nextCursor, 'base64url').toString())).toEqual({ id: imageId(1), createdAt: images[0].createdAt.toISOString() });
    const second = await dispatch('GET', `/assets?limit=2&search=portrait&cursor=${first.body.nextCursor}`);
    expect(second.status).toBe(200);
    expect(second.body.items.map((item: Row) => item.id)).toEqual([imageId(4), imageId(2)]);
    expect(second.body).toMatchObject({ total: 3, nextCursor: null });
    const where = { ...ownedKeptWhere, AND: [{ prompt: { contains: 'portrait' } }] };
    expect(mocks.db.generatedImage.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.generatedImage.findMany.mock.calls[1][0].where.AND[0]).toEqual(where);
    expect(mocks.db.generatedImage.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ take: 3, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }));
    expect(mocks.db.generatedImage.count).toHaveBeenLastCalledWith({ where });
    const last = await dispatch('GET', `/assets?limit=2&search=portrait&cursor=${imageId(2)}`);
    expect(last.body).toEqual({ items: [], total: 3, nextCursor: null });
  });

  it.each([3, 5, 6, 7, 8, 9, 99])('rejects foreign, unsaved, unfinished, orphaned or missing cursor %i without widening scope', async number => {
    const response = await dispatch('GET', `/assets?mine=false&userId=${otherId}&cursor=${imageId(number)}`);
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: '无效画廊游标' });
    expect(mocks.db.generatedImage.findFirst).toHaveBeenCalledWith({
      where: { AND: [{ ...ownedKeptWhere, AND: [{}] }, { id: imageId(number) }] }, select: { id: true, createdAt: true },
    });
    expect(mocks.db.generatedImage.findMany).not.toHaveBeenCalled();
    expect(mocks.db.generatedImage.count).not.toHaveBeenCalled();
  });

  it('keeps search filtering in empty results and cursor validation', async () => {
    expect((await dispatch('GET', '/assets?search=unmatched')).body).toEqual({ items: [], total: 0, nextCursor: null });
    expect((await dispatch('GET', `/assets?search=unmatched&cursor=${imageId(1)}`)).status).toBe(400);
    expect(mocks.db.generatedImage.findMany).toHaveBeenCalledTimes(1);
  });

  it.each(['favorite=invalid', 'limit=0', 'limit=101', 'limit=1.5', 'limit=abc', 'cursor=invalid', `search=${'x'.repeat(201)}`])('validates %s before database access', async query => {
    expect((await dispatch('GET', `/assets?${query}`)).status).toBe(400);
    expect(mocks.db.generatedImage.findMany).not.toHaveBeenCalled();
    expect(mocks.db.generatedImage.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.generatedImage.count).not.toHaveBeenCalled();
  });
});

describe('public gallery privacy and existing group management', () => {
  beforeEach(() => {
    images.push(
      image(10, { userId: otherId, isPublic: true, lifecycle: 'active', keptAt: null, favorites: [{ id: 'favorite', visitorId: ownerId }] }),
      image(11, { isPublic: true, galleryGroupId: groupId }),
      image(12, { galleryGroupId: groupId }),
      image(13, { isPublic: true, lifecycle: 'discarded' }),
      image(14, { isPublic: true, status: 'failed' }),
      image(15, { userId: otherId, galleryGroupId: privateGroupId }),
    );
    groups = [
      { id: groupId, userId: ownerId, name: 'Mixed group', coverImageId: imageId(12), createdAt: new Date(), updatedAt: new Date() },
      { id: privateGroupId, userId: otherId, name: 'Private group', coverImageId: imageId(15), createdAt: new Date(), updatedAt: new Date() },
    ];
  });

  it('filters list items and total by isPublic with the existing seven-day and ungrouped rules', async () => {
    const response = await dispatch('GET', '/?favorite=true&search=portrait&isPublic=false');
    expect(response.status).toBe(200);
    expect(response.body.items.map((item: Row) => item.id)).toEqual([imageId(10)]);
    expect(response.body.total).toBe(1);
    const where = {
      status: 'completed', isPublic: true, lifecycle: { not: 'discarded' },
      createdAt: { gte: galleryWindowStart() }, galleryGroupId: null,
      AND: [{ prompt: { contains: 'portrait' } }], favorites: { some: { visitorId: ownerId } },
    };
    expect(mocks.db.generatedImage.findMany.mock.calls[0][0].where).toEqual({ AND: [where, {}] });
    expect(mocks.db.generatedImage.count).toHaveBeenCalledWith({ where });
    const mine = await dispatch('GET', '/?mine=true');
    expect(mine.body.items).toEqual([]);
    expect(mine.body.total).toBe(0);
    expect(mocks.db.generatedImage.findMany.mock.calls[1][0].where.AND[0]).toMatchObject({ userId: ownerId, isPublic: true });
  });

  it('filters group membership and included images, with no private cover ID or signed URLs', async () => {
    const response = await dispatch('GET', '/groups?mine=true&search=portrait&isPublic=false');
    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(1);
    expect(response.body[0]).toMatchObject({
      id: groupId, coverImageId: imageId(11), imageCount: 1, cover: { id: imageId(11) }, images: [{ id: imageId(11) }],
    });
    const args = mocks.db.galleryGroup.findMany.mock.calls[0][0];
    expect(args.where.images.some).toEqual({
      status: 'completed', isPublic: true, lifecycle: { not: 'discarded' },
      createdAt: { gte: galleryWindowStart() }, userId: ownerId, AND: [{ prompt: { contains: 'portrait' } }],
    });
    expect(args.include.images.where).toEqual(args.where.images.some);
    const payload = JSON.stringify(response.body);
    for (const hidden of [imageId(2), imageId(12), imageId(15), privateGroupId, 'access_token', 'accessToken']) expect(payload).not.toContain(hidden);
  });

  it.each([1, 3, 12, 15])('hides private image %i in detail and favorite targets, including owned ones', async number => {
    expect((await dispatch('GET', `/${imageId(number)}`)).status).toBe(404);
    expect((await dispatch('PATCH', `/${imageId(number)}/favorite`)).status).toBe(404);
    const calls = mocks.db.generatedImage.findFirst.mock.calls;
    expect(calls[0][0].where).toEqual({ id: imageId(number), status: 'completed', isPublic: true, lifecycle: { not: 'discarded' }, createdAt: { gte: galleryWindowStart() } });
    expect(calls[1][0].where).toEqual({ id: imageId(number), status: 'completed', isPublic: true, lifecycle: { not: 'discarded' } });
    expect(mocks.db.galleryFavorite.findUnique).not.toHaveBeenCalled();
    expect(mocks.db.galleryFavorite.create).not.toHaveBeenCalled();
    expect(mocks.db.galleryFavorite.delete).not.toHaveBeenCalled();
  });

  it('preserves public detail/favorites and the detail seven-day cutoff', async () => {
    const detail = await dispatch('GET', `/${imageId(10)}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ id: imageId(10), isMine: false, imageUrl: `/images/${imageId(10)}.png` });
    expect(detail.body).not.toHaveProperty('accessToken');
    expect((await dispatch('GET', `/${imageId(4)}`)).status).toBe(404);
    expect((await dispatch('PATCH', `/${imageId(10)}/favorite`)).body).toEqual({ isFavorite: true });
    expect(mocks.db.galleryFavorite.create).toHaveBeenCalledWith({ data: { imageId: imageId(10), visitorId: ownerId } });
    mocks.db.galleryFavorite.findUnique.mockResolvedValueOnce({ id: 'existing-favorite' });
    expect((await dispatch('PATCH', `/${imageId(10)}/favorite`)).body).toEqual({ isFavorite: false });
    expect(mocks.db.galleryFavorite.delete).toHaveBeenCalledWith({ where: { id: 'existing-favorite' } });
  });

  it.each([
    ['GET', '/'], ['GET', '/groups'], ['GET', `/${imageId(10)}`], ['PATCH', `/${imageId(10)}/favorite`],
    ['POST', '/groups'], ['PATCH', `/groups/${groupId}`], ['DELETE', `/groups/${groupId}`],
  ])('keeps authentication and gallery permission on %s %s', async (method, url) => {
    expect((await dispatch(method, url, null)).status).toBe(401);
    users[0].canUseGallery = false;
    expect((await dispatch(method, url)).status).toBe(403);
    expect(mocks.db.generatedImage.findMany).not.toHaveBeenCalled();
    expect(mocks.db.generatedImage.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.galleryGroup.findMany).not.toHaveBeenCalled();
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });

  it('does not add workspace permission to public routes', async () => {
    users[0].canUseWorkspace = false;
    expect((await dispatch('GET', '/')).status).toBe(200);
    expect((await dispatch('GET', '/groups')).status).toBe(200);
    expect((await dispatch('GET', `/${imageId(10)}`)).status).toBe(200);
  });

  it('keeps owner-only private group creation, editing and dissolution without deleting or publishing images', async () => {
    const created = await dispatch('POST', '/groups', ownerId, { imageIds: [imageId(1), imageId(5)], name: 'My private group' });
    expect(created.status).toBe(201);
    const id = created.body.id;
    expect(mocks.db.generatedImage.findMany.mock.calls[0][0].where).toEqual({
      id: { in: [imageId(1), imageId(5)] }, userId: ownerId, status: 'completed',
      lifecycle: { not: 'discarded' }, createdAt: { gte: galleryWindowStart() }, galleryGroupId: null,
    });
    expect((await dispatch('PATCH', `/groups/${id}`, otherId, { name: 'Forbidden' })).status).toBe(404);
    expect((await dispatch('PATCH', `/groups/${id}`, ownerId, { name: 'Renamed', coverImageId: imageId(5) })).status).toBe(200);
    expect((await dispatch('DELETE', `/groups/${id}`, otherId)).status).toBe(404);
    expect((await dispatch('GET', '/groups')).body.map((group: Row) => group.id)).not.toContain(id);
    expect((await dispatch('DELETE', `/groups/${id}`)).status).toBe(200);
    expect(mocks.db.generatedImage.updateMany).toHaveBeenLastCalledWith({ where: { userId: ownerId, galleryGroupId: id }, data: { galleryGroupId: null } });
    for (const number of [1, 5]) {
      expect(images.find(row => row.id === imageId(number))).toMatchObject({ lifecycle: 'kept', isPublic: false, galleryGroupId: null });
    }
    expect(mocks.db.generatedImage.delete).not.toHaveBeenCalled();
    expect(mocks.db.generatedImage.deleteMany).not.toHaveBeenCalled();
  });
});


describe('automatic gallery user folders', () => {
  it('counts all visible images including grouped and later pages, ordered by username', async () => {
    users[0].username = 'zebra';
    users[1].username = 'alice';
    images = [
      ...Array.from({ length: 27 }, (_, index) => image(index + 100, { isPublic: true, galleryGroupId: index < 5 ? groupId : null })),
      image(200, { isPublic: true, userId: otherId }),
      image(201, { isPublic: true, userId: null, user: null }),
      image(202, { isPublic: false }),
      image(203, { isPublic: true, status: 'pending' }),
      image(204, { isPublic: true, lifecycle: 'discarded' }),
      image(205, { isPublic: true, createdAt: oldDate }),
    ];
    const response = await dispatch('GET', '/folders?limit=1');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ folders: [
      { ownerId: otherId, ownerName: 'alice', imageCount: 1, isMine: false },
      { ownerId, ownerName: 'zebra', imageCount: 27, isMine: true },
      { ownerId: null, ownerName: '未知用户', imageCount: 1, isMine: false },
    ], total: 29 });
    expect(mocks.db.generatedImage.groupBy.mock.calls[0][0].where).toMatchObject({ isPublic: true, status: 'completed', lifecycle: { not: 'discarded' } });
    expect(mocks.db.generatedImage.findMany).not.toHaveBeenCalled();
    expect(JSON.stringify(response.body)).not.toMatch(/accessToken|fixture-access-token/);
  });

  it('applies search, favorite and mine filters before computing folder counts', async () => {
    images = [
      image(100, { isPublic: true, prompt: 'cup', favorites: [{ id: 'f1', visitorId: ownerId }] }),
      image(101, { isPublic: true, prompt: 'cup', userId: otherId, favorites: [{ id: 'f2', visitorId: ownerId }] }),
      image(102, { isPublic: true, prompt: 'cup', favorites: [{ id: 'f3', visitorId: otherId }] }),
      image(103, { isPublic: true, prompt: 'soap', favorites: [{ id: 'f4', visitorId: ownerId }] }),
    ];
    const response = await dispatch('GET', '/folders?search=cup&favorite=true&mine=true');
    expect(response.body).toEqual({ folders: [{ ownerId, ownerName: 'Owner', imageCount: 1, isMine: true }], total: 1 });
  });

  it('scopes both ungrouped pages and existing groups to the selected owner', async () => {
    groups = [{ id: groupId, userId: ownerId, name: 'Owner group', coverImageId: imageId(102), createdAt: new Date(), updatedAt: new Date() }];
    images = [
      image(100, { isPublic: true }), image(101, { isPublic: true, userId: otherId }),
      image(102, { isPublic: true, galleryGroupId: groupId }),
      image(103, { isPublic: true, userId: null, user: null }),
    ];
    expect((await dispatch('GET', '/?ownerId=' + otherId)).body.items.map((item: Row) => item.id)).toEqual([imageId(101)]);
    expect((await dispatch('GET', '/groups?ownerId=' + otherId)).body).toEqual([]);
    expect((await dispatch('GET', '/groups?ownerId=' + ownerId)).body[0].images.map((item: Row) => item.id)).toEqual([imageId(102)]);
    expect((await dispatch('GET', '/?ownerId=unassigned')).body.items.map((item: Row) => item.id)).toEqual([imageId(103)]);
    expect((await dispatch('GET', '/?mine=true&ownerId=' + otherId)).body.total).toBe(0);
    expect((await dispatch('GET', '/folders?mine=true&ownerId=' + otherId)).body.folders).toEqual([]);
  });

  it('retains authentication, gallery permission and strict owner query validation', async () => {
    expect((await dispatch('GET', '/folders', null)).status).toBe(401);
    users[0].canUseGallery = false;
    expect((await dispatch('GET', '/folders')).status).toBe(403);
    users[0].canUseGallery = true;
    expect((await dispatch('GET', '/?ownerId=invalid')).status).toBe(400);
    expect((await dispatch('GET', '/groups?ownerId=invalid')).status).toBe(400);
    expect(mocks.db.generatedImage.groupBy).not.toHaveBeenCalled();
  });
});


describe('画廊视频文件夹与私有视频列表', () => {
  const ownedVideoWhere = () => ({
    userId: ownerId, status: 'completed', videoUrl: { not: '' },
    createdAt: { gte: galleryWindowStart() }, AND: [{}],
  });

  it('按当前用户汇总全部有效视频，包含后续页且保持文件夹返回结构', async () => {
    videos.push(...Array.from({ length: 26 }, (_, index) => video(index + 100)));
    videos.push(video(200, { createdAt: galleryWindowStart() }));
    videos.push(video(201, { createdAt: new Date(galleryWindowStart().getTime() - 1) }));
    const response = await dispatch('GET', '/folders?mediaType=video&limit=1&mine=false');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ folders: [
      { ownerId, ownerName: 'Owner', imageCount: 28, isMine: true },
    ], total: 28 });
    expect(mocks.db.generatedVideo.groupBy).toHaveBeenCalledWith({
      by: ['userId'], where: ownedVideoWhere(), _count: { _all: true },
    });
    expect(mocks.db.generatedVideo.findMany).not.toHaveBeenCalled();
    expect(mocks.db.generatedImage.groupBy).not.toHaveBeenCalled();
    expect(JSON.stringify(response.body)).not.toMatch(/videoUrl|access_token|storageDir|negativePrompt/);
  });

  it('显式 image 与省略 mediaType 保持相同的图片文件夹行为', async () => {
    images.push(image(100, { isPublic: true }));
    const implicit = await dispatch('GET', '/folders');
    const explicit = await dispatch('GET', '/folders?mediaType=image');
    expect(explicit).toEqual(implicit);
    expect(explicit.body).toEqual({ folders: [
      { ownerId, ownerName: 'Owner', imageCount: 1, isMine: true },
    ], total: 1 });
    expect(mocks.db.generatedVideo.groupBy).not.toHaveBeenCalled();
  });

  it('视频文件夹先应用搜索和 ownerId，并且 mine 不能扩大本人作用域', async () => {
    videos.push(video(100, { prompt: 'running cat' }));
    const response = await dispatch('GET', `/folders?mediaType=video&search=%20cat%20&ownerId=${ownerId}&mine=false`);
    expect(response.body).toEqual({ folders: [
      { ownerId, ownerName: 'Owner', imageCount: 1, isMine: true },
    ], total: 1 });
    expect(mocks.db.generatedVideo.groupBy.mock.calls[0][0].where).toEqual({
      ...ownedVideoWhere(), AND: [{ prompt: { contains: 'cat' } }, { userId: ownerId }],
    });
    for (const mine of ['true', 'false']) {
      for (const selectedOwner of [otherId, 'unassigned']) {
        const filtered = await dispatch('GET', `/folders?mediaType=video&mine=${mine}&ownerId=${selectedOwner}`);
        expect(filtered.body).toEqual({ folders: [], total: 0 });
      }
    }
  });

  it('视频没有收藏记录时，文件夹和列表的收藏筛选均为空', async () => {
    expect((await dispatch('GET', '/folders?mediaType=video&favorite=true')).body).toEqual({ folders: [], total: 0 });
    expect((await dispatch('GET', '/videos?favorite=true')).body).toEqual({ items: [], total: 0, nextCursor: null });
    expect(mocks.db.generatedVideo.groupBy.mock.calls[0][0].where).toEqual({
      ...ownedVideoWhere(), AND: [{}, { id: { in: [] } }],
    });
    expect(mocks.db.galleryFavorite.findUnique).not.toHaveBeenCalled();
    expect(mocks.db.galleryFavorite.create).not.toHaveBeenCalled();
  });

  it('忽略伪造的状态和用户参数，仅返回本人近七天已完成且非空 URL 的视频', async () => {
    const response = await dispatch('GET', `/videos?mine=false&userId=${otherId}&status=queued&isPublic=true&createdAt=2000-01-01`);
    expect(response.status).toBe(200);
    expect(response.body.items.map((item: Row) => item.id)).toEqual([videoId(1)]);
    expect(response.body).toMatchObject({ total: 1, nextCursor: null });
    expect(Object.keys(response.body).sort()).toEqual(['items', 'nextCursor', 'total']);
    expect(mocks.db.generatedVideo.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { AND: [ownedVideoWhere(), {}] }, take: 21, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }));
    expect(mocks.db.generatedVideo.count).toHaveBeenCalledWith({ where: ownedVideoWhere() });
    expect(mocks.db.generatedImage.findMany).not.toHaveBeenCalled();
  });

  it('只选择安全展示字段，生成可验证的本地视频签名 URL 且不泄漏内部字段', async () => {
    videos[0].videoUrl += '?download=1';
    const response = await dispatch('GET', '/videos');
    const item = response.body.items[0];
    expect(item).toMatchObject({
      id: videoId(1), userId: ownerId, prompt: 'moving portrait', provider: 'fixture', model: 'fixture-video',
      width: 1152, height: 768, numFrames: 121, frameRate: 24, ownerName: 'Owner', isMine: true,
    });
    expect(item.videoUrl).toMatch(new RegExp(`^/videos/${videoId(1)}\\.mp4\\?download=1&access_token=`));
    const url = new URL(item.videoUrl, 'http://gallery.test');
    expect(isValidVideoAccessToken({ id: item.id, userId: item.userId }, url.searchParams.get('access_token'))).toBe(true);
    expect(Object.keys(item).sort()).toEqual([
      'id', 'userId', 'prompt', 'provider', 'model', 'width', 'height', 'numFrames', 'frameRate',
      'createdAt', 'videoUrl', 'ownerName', 'isMine',
    ].sort());
    expect(mocks.db.generatedVideo.findMany.mock.calls[0][0].select).toEqual({
      id: true, userId: true, prompt: true, provider: true, model: true, width: true, height: true,
      numFrames: true, frameRate: true, createdAt: true, videoUrl: true, user: { select: { username: true } },
    });
    for (const field of ['user', 'negativePrompt', 'remoteTaskId', 'remoteVideoId', 'storageDir', 'error', 'apiKey', 'sourceImageUrl', 'keyframeUrls']) {
      expect(item).not.toHaveProperty(field);
    }
    expect(JSON.stringify(response.body)).not.toMatch(/internal-|internal |private-source|private-frame/);
  });

  it('不同登录用户只能看到各自的视频文件夹和签名视频', async () => {
    const folders = await dispatch('GET', '/folders?mediaType=video', otherId);
    expect(folders.body).toEqual({ folders: [
      { ownerId: otherId, ownerName: 'Other', imageCount: 1, isMine: true },
    ], total: 1 });
    const response = await dispatch('GET', '/videos', otherId);
    expect(response.body.items.map((item: Row) => item.id)).toEqual([videoId(3)]);
    expect(response.body.items[0]).toMatchObject({ userId: otherId, ownerName: 'Other', isMine: true });
    const url = new URL(response.body.items[0].videoUrl, 'http://gallery.test');
    expect(isValidVideoAccessToken({ id: videoId(3), userId: otherId }, url.searchParams.get('access_token'))).toBe(true);
    expect(isValidVideoAccessToken({ id: videoId(3), userId: ownerId }, url.searchParams.get('access_token'))).toBe(false);
    expect((await dispatch('GET', `/videos?ownerId=${ownerId}`, otherId)).body).toEqual({ items: [], total: 0, nextCursor: null });
  });

  it('视频 ownerId 与本人作用域相交，搜索在列表和计数中保持一致', async () => {
    videos.push(video(100, { prompt: 'running cat' }));
    const response = await dispatch('GET', `/videos?search=%20cat%20&ownerId=${ownerId}&mine=true`);
    expect(response.body.items.map((item: Row) => item.id)).toEqual([videoId(100)]);
    expect(response.body.total).toBe(1);
    const where = { ...ownedVideoWhere(), AND: [{ prompt: { contains: 'cat' } }, { userId: ownerId }] };
    expect(mocks.db.generatedVideo.findMany.mock.calls[0][0].where).toEqual({ AND: [where, {}] });
    expect(mocks.db.generatedVideo.count).toHaveBeenCalledWith({ where });
    for (const mine of ['true', 'false']) {
      for (const selectedOwner of [otherId, 'unassigned']) {
        const filtered = await dispatch('GET', `/videos?mine=${mine}&ownerId=${selectedOwner}`);
        expect(filtered.body).toEqual({ items: [], total: 0, nextCursor: null });
      }
    }
  });

  it('按创建时间和 id 稳定分页，额外查询一条并且末页没有伪 nextCursor', async () => {
    const now = new Date();
    videos = [video(1, { createdAt: now }), video(2, { createdAt: now }), video(3, { createdAt: new Date(now.getTime() - 1000) })];
    const first = await dispatch('GET', '/videos?limit=2');
    expect(first.body.items.map((item: Row) => item.id)).toEqual([videoId(2), videoId(1)]);
    expect(first.body.total).toBe(3);
    expect(JSON.parse(Buffer.from(first.body.nextCursor, 'base64url').toString())).toEqual({ id: videoId(1), createdAt: now.toISOString() });
    expect(mocks.db.generatedVideo.findMany.mock.calls[0][0].take).toBe(3);
    const second = await dispatch('GET', `/videos?limit=2&cursor=${first.body.nextCursor}`);
    expect(second.body.items.map((item: Row) => item.id)).toEqual([videoId(3)]);
    expect(second.body).toMatchObject({ total: 3, nextCursor: null });
    expect(mocks.db.generatedVideo.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.generatedVideo.findMany.mock.calls[1][0]).toMatchObject({ take: 3 });
    expect(mocks.db.generatedVideo.findMany.mock.calls[1][0]).not.toHaveProperty('cursor');
    expect(mocks.db.generatedVideo.findMany.mock.calls[1][0].where.AND[0]).toEqual(ownedVideoWhere());
    const exact = await dispatch('GET', '/videos?limit=3');
    expect(exact.body.items).toHaveLength(3);
    expect(exact.body.nextCursor).toBeNull();
    const last = await dispatch('GET', `/videos?limit=2&cursor=${videoId(3)}`);
    expect(last.body).toEqual({ items: [], total: 3, nextCursor: null });
  });

  it.each([2, 3, 4, 5, 6, 7, 99])('拒绝过期、其他用户、未完成、无文件或不存在的视频游标 %i', async number => {
    const response = await dispatch('GET', `/videos?mine=false&userId=${otherId}&cursor=${videoId(number)}`);
    expect(response).toEqual({ status: 400, body: { error: '无效画廊游标' } });
    expect(mocks.db.generatedVideo.findFirst).toHaveBeenCalledWith({
      where: { AND: [ownedVideoWhere(), { id: videoId(number) }] }, select: { id: true, createdAt: true },
    });
    expect(mocks.db.generatedVideo.findMany).not.toHaveBeenCalled();
    expect(mocks.db.generatedVideo.count).not.toHaveBeenCalled();
  });

  it.each(['search=unmatched', `ownerId=${otherId}`, 'favorite=true'])('游标校验保留当前过滤条件 %s', async query => {
    const response = await dispatch('GET', `/videos?${query}&cursor=${videoId(1)}`);
    expect(response.status).toBe(400);
    expect(mocks.db.generatedVideo.findMany).not.toHaveBeenCalled();
    expect(mocks.db.generatedVideo.count).not.toHaveBeenCalled();
  });

  it.each([
    'limit=0', 'limit=101', 'limit=1.5', 'limit=abc', 'cursor=invalid', `search=${'x'.repeat(201)}`,
    'ownerId=invalid', 'mediaType=audio', 'mine=invalid', 'favorite=invalid', 'page=0',
  ])('视频列表和文件夹在访问数据库前校验 %s', async query => {
    expect((await dispatch('GET', `/videos?${query}`)).status).toBe(400);
    expect((await dispatch('GET', `/folders?mediaType=video&${query}`)).status).toBe(400);
    expect(mocks.db.generatedVideo.findMany).not.toHaveBeenCalled();
    expect(mocks.db.generatedVideo.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.generatedVideo.count).not.toHaveBeenCalled();
    expect(mocks.db.generatedVideo.groupBy).not.toHaveBeenCalled();
    expect(mocks.db.generatedImage.groupBy).not.toHaveBeenCalled();
  });

  it.each(['/videos', '/folders?mediaType=video'])('认证和画廊权限仍保护 %s', async path => {
    expect((await dispatch('GET', path, null)).status).toBe(401);
    expect((await dispatch('GET', path, videoId(99))).status).toBe(401);
    users[0].isActive = false;
    expect((await dispatch('GET', path)).status).toBe(401);
    users[0].isActive = true;
    users[0].canUseGallery = false;
    expect((await dispatch('GET', path)).status).toBe(403);
    expect(mocks.db.generatedVideo.groupBy).not.toHaveBeenCalled();
    expect(mocks.db.generatedVideo.findMany).not.toHaveBeenCalled();
    expect(mocks.db.generatedVideo.count).not.toHaveBeenCalled();
    users[0].canUseGallery = true;
    users[0].canUseWorkspace = false;
    expect((await dispatch('GET', path)).status).toBe(200);
  });
});

afterEach(() => vi.unstubAllEnvs());
describe('personal gallery ownership', () => {
  beforeEach(() => {
    vi.stubEnv('APP_EDITION', 'personal');
    vi.stubEnv('ADMIN_USERNAME', 'Owner');
    users[0].password = 'verified-owner-fixture-hash';
    mocks.db.admin.findUnique.mockResolvedValue({ id: 'owner-admin', password: users[0].password });
    images.push(image(10, { userId: otherId, isPublic: true }));
    groups.push({ id: privateGroupId, userId: ownerId, name: 'Personal group', coverImageId: imageId(11), createdAt: new Date(), updatedAt: new Date() });
    images.push(image(11, { galleryGroupId: privateGroupId }));
  });

  it('lists private personal images and never includes other users public images', async () => {
    const response = await dispatch('GET', '/');
    expect(response.status).toBe(200);
    expect(response.body.items.map((row: Row) => row.id)).toEqual(expect.arrayContaining([imageId(1), imageId(5)]));
    expect(response.body.items.every((row: Row) => row.userId === ownerId)).toBe(true);
    expect(JSON.stringify(response.body)).not.toContain(imageId(10));
    expect(response.body.items[0].imageUrl).toContain('access_token=');
  });

  it('applies the same private owner scope to folders and groups and cannot be overridden by ownerId', async () => {
    const folders = await dispatch('GET', '/folders');
    expect(folders.status).toBe(200);
    expect(folders.body.folders.map((row: Row) => row.ownerId)).toEqual([ownerId]);
    const result = await dispatch('GET', '/groups');
    expect(result.body.map((row: Row) => row.id)).toEqual([privateGroupId]);
    for (const path of ['/', '/folders', '/groups']) {
      const result = await dispatch('GET', `${path}?ownerId=${otherId}`);
      expect(result.status).toBe(200);
      const entries = Array.isArray(result.body) ? result.body : result.body.items || result.body.folders;
      expect(entries).toEqual([]);
    }
  });

  it('个人版视频文件夹和列表仍保持本人范围，并保留画廊权限', async () => {
    const folders = await dispatch('GET', '/folders?mediaType=video');
    expect(folders.body).toEqual({ folders: [
      { ownerId, ownerName: 'Owner', imageCount: 1, isMine: true },
    ], total: 1 });
    const response = await dispatch('GET', '/videos');
    expect(response.body.items.map((item: Row) => item.id)).toEqual([videoId(1)]);
    expect((await dispatch('GET', `/videos?ownerId=${otherId}`)).body.items).toEqual([]);
    expect((await dispatch('GET', `/folders?mediaType=video&ownerId=${otherId}`)).body.folders).toEqual([]);
    expect((await dispatch('GET', '/videos', otherId)).status).toBe(401);
    users[0].canUseGallery = false;
    expect((await dispatch('GET', '/videos')).status).toBe(403);
  });

  it('allows own private detail and favorite while rejecting foreign and discarded images', async () => {
    expect((await dispatch('GET', `/${imageId(1)}`)).status).toBe(200);
    expect((await dispatch('PATCH', `/${imageId(1)}/favorite`)).status).toBe(200);
    for (const id of [imageId(3), imageId(10), imageId(6)]) {
      expect((await dispatch('GET', `/${id}`)).status).toBe(404);
      expect((await dispatch('PATCH', `/${id}/favorite`)).status).toBe(404);
    }
  });
});

describe('gallery provider and model filters', () => {
  it('returns channel labels with corresponding models for public images, videos, and retained assets, and filters lists accurately', async () => {
    mocks.db.apiConfig.findMany.mockResolvedValue([
      { provider: 'custom-a', displayName: '视觉通道A' },
      { provider: 'custom-v', displayName: '视频通道V' },
    ]);
    images = [
      image(10, { isPublic: true, provider: 'custom-a', model: 'gpt-image-1.5', lifecycle: 'active', keptAt: null }),
      image(11, { isPublic: true, provider: 'custom-a', model: 'gpt-image-1', lifecycle: 'active', keptAt: null }),
      image(12, { isPublic: true, provider: 'gemini', model: 'gemini-2.5-flash-image', lifecycle: 'active', keptAt: null }),
      image(13, { isPublic: false, provider: 'custom-a', model: 'kept-only-model', lifecycle: 'kept', createdAt: oldDate }),
    ];
    videos = [
      video(10, { provider: 'custom-v', model: 'grok-imagine-video-1.5' }),
      video(11, { provider: 'custom-v', model: 'seedance-2.5-720p-pro' }),
    ];

    // Public image filters ignore active provider/model params so all visible channels stay selectable.
    const imageFilters = await dispatch('GET', '/filters?provider=custom-a&model=gpt-image-1.5');
    expect(imageFilters.status).toBe(200);
    expect(imageFilters.body.providers).toEqual([
      {
        provider: 'custom-a',
        providerLabel: '视觉通道A',
        count: 2,
        models: [
          { model: 'gpt-image-1', count: 1 },
          { model: 'gpt-image-1.5', count: 1 },
        ],
      },
      {
        provider: 'gemini',
        providerLabel: 'Google Gemini',
        count: 1,
        models: [{ model: 'gemini-2.5-flash-image', count: 1 }],
      },
    ]);

    // Filtering images & folders by provider + model narrows results strictly.
    const filteredImages = await dispatch('GET', '/?provider=custom-a&model=gpt-image-1.5');
    expect(filteredImages.status).toBe(200);
    expect(filteredImages.body.items.map((item: Row) => item.id)).toEqual([imageId(10)]);

    const filteredFolders = await dispatch('GET', '/folders?provider=gemini');
    expect(filteredFolders.body.total).toBe(1);

    // Video filters & video listing support provider + model.
    const videoFilters = await dispatch('GET', '/filters?mediaType=video');
    expect(videoFilters.status).toBe(200);
    expect(videoFilters.body.providers).toEqual([
      {
        provider: 'custom-v',
        providerLabel: '视频通道V',
        count: 2,
        models: [
          { model: 'grok-imagine-video-1.5', count: 1 },
          { model: 'seedance-2.5-720p-pro', count: 1 },
        ],
      },
    ]);
    const filteredVideos = await dispatch('GET', '/videos?provider=custom-v&model=grok-imagine-video-1.5');
    expect(filteredVideos.body.items.map((item: Row) => item.id)).toEqual([videoId(10)]);

    // Retained assets filters include old kept images and require workspace permission.
    users[0].canUseGallery = false;
    const assetFilters = await dispatch('GET', '/filters?assetsOnly=true');
    expect(assetFilters.status).toBe(200);
    expect(assetFilters.body.providers).toEqual([
      {
        provider: 'custom-a',
        providerLabel: '视觉通道A',
        count: 1,
        models: [{ model: 'kept-only-model', count: 1 }],
      },
    ]);
    expect((await dispatch('GET', '/filters')).status).toBe(403);
    users[0].canUseWorkspace = false;
    expect((await dispatch('GET', '/filters?assetsOnly=true')).status).toBe(403);
  });
});
