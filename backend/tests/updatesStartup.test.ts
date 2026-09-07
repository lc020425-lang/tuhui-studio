import { afterEach, expect, it, vi } from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./databaseFixture')).allocateDatabaseFixture());
const holder = vi.hoisted(() => ({ db: null as unknown as import('@prisma/client').PrismaClient }));
vi.mock('../src/utils/prisma', () => ({ get prisma() { return holder.db; }, applySqlitePragmas: vi.fn(async () => undefined) }));
vi.mock('../src/config/environment', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/config/environment')>();
  return { ...actual, environment: { ...actual.environment, host: '127.0.0.1', port: 0 } };
});
vi.mock('../src/services/generation', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/services/generation')>();
  return { ...actual, recoverInterruptedGenerations: vi.fn(actual.recoverInterruptedGenerations), cleanupStaleGenerations: vi.fn(actual.cleanupStaleGenerations) };
});
vi.mock('../src/routes/video', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/routes/video')>();
  return { ...actual, recoverInterruptedVideoGenerations: vi.fn(actual.recoverInterruptedVideoGenerations) };
});
vi.mock('../src/samples/runtime', () => ({ startSampleWorkers: vi.fn(async () => ({ stop: vi.fn(async () => undefined) })) }));
import { PrismaClient } from '@prisma/client';
import { writeFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { bootstrap, shutdown } from '../src/server';
import { recoverInterruptedGenerations, cleanupStaleGenerations } from '../src/services/generation';
import { recoverInterruptedVideoGenerations } from '../src/routes/video';
import { startSampleWorkers } from '../src/samples/runtime';
import { getUploadDirectory } from '../src/services/imageStorage';
import { getVideoUploadDirectory } from '../src/services/videoStorage';
import { existsSync } from 'node:fs';
let booted = false;
afterEach(async () => {
  if (booted) {
    // Advance only the clock: shutdown still performs its actual drain and timer/worker cleanup.
    vi.useFakeTimers({ toFake: ['Date'] });
    const done = shutdown('isolated-test');
    vi.setSystemTime(Date.now() + 6000);
    await done;
    vi.useRealTimers();
  }
  await holder.db?.$disconnect();
  vi.unstubAllEnvs();
});
it('held startup verifies seed, database and storage without recovering or dispatching models; removal resumes exactly once', async () => {
  holder.db = new PrismaClient({ datasources: { db: { url: fixture.databaseUrl } } });
  const lock = path.join(fixture.fixture, 'startup-maintenance.lock');
  writeFileSync(lock, 'hold');
  vi.stubEnv('UPDATE_MAINTENANCE_FILE', lock);
  const image = await holder.db.generatedImage.create({ data: { provider: 'offline', model: 'synthetic', prompt: 'No provider configured', imageUrl: '', status: 'running' } });
  const server = await bootstrap(); booted = true;
  expect(await holder.db.user.count({ where: { roles: { some: { role: 'admin' } } } })).toBeGreaterThan(0);
  expect(existsSync(getUploadDirectory())).toBe(true); expect(existsSync(getVideoUploadDirectory())).toBe(true);
  await request(server).get('/api/health').expect(200);
  expect(recoverInterruptedGenerations).not.toHaveBeenCalled();
  expect(recoverInterruptedVideoGenerations).not.toHaveBeenCalled();
  expect(cleanupStaleGenerations).not.toHaveBeenCalled();
  expect(startSampleWorkers).not.toHaveBeenCalled();
  expect((await holder.db.generatedImage.findUniqueOrThrow({ where: { id: image.id } })).status).toBe('running');
  await request(server).post('/api/generate').send({}).expect(503);
  unlinkSync(lock); // Only the disposable fixture's own marker, never the shared app control file.
  await vi.waitFor(() => expect(startSampleWorkers).toHaveBeenCalledTimes(1), { timeout: 3000 });
  expect(recoverInterruptedGenerations).toHaveBeenCalledTimes(1);
  expect(recoverInterruptedVideoGenerations).toHaveBeenCalledTimes(1);
  expect(cleanupStaleGenerations).toHaveBeenCalledTimes(1);
  expect((await holder.db.generatedImage.findUniqueOrThrow({ where: { id: image.id } })).status).toBe('failed');
});
