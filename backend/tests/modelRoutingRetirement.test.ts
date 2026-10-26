import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const db = vi.hoisted(() => ({ channels: vi.fn(), settings: vi.fn(), logical: vi.fn() }));
vi.mock('../src/utils/prisma', () => ({ prisma: { apiConfig: { findMany: db.channels }, siteConfig: { findMany: db.settings }, logicalModel: { findMany: db.logical } } }));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
import { configRouter } from '../src/routes/config';
import { loadModelRoutingSettings } from '../src/services/modelRouting';
import { taskRequestFromRecord } from '../src/services/generationRunner';
const app = express(); app.use('/api/config', configRouter);
beforeEach(() => {
  vi.clearAllMocks();
  db.channels.mockResolvedValue([{ provider: 'custom-6a4cffde-3afe-4e56-9e1f-9b1194385c78', displayName: '实际渠道', models: '["gpt-image-1"]', apiProtocol: 'openai-images', capabilities: '{"gpt-image-1":{"textToImage":true,"imageToImage":true}}' }]);
  db.settings.mockResolvedValue([{ key: 'model_catalog_mode', value: 'logical' }]);
  db.logical.mockRejectedValue(new Error('Retired catalogs must not query logical models'));
});
describe('retired model routing', () => {
  it.each(['/api/config/admin/routing', '/api/config/admin/routing/settings', '/api/config/admin/routing/models'])('returns 404 for retired settings endpoint %s', async url => {
    expect((await request(app).get(url)).status).toBe(404);
  });
  it('lists real supplier models even when an old catalog mode is stored', async () => {
    const response = await request(app).get('/api/config/providers/image');
    expect(response.status).toBe(200);
    expect(response.body.map((provider: { provider: string }) => provider.provider)).toEqual(['custom-6a4cffde-3afe-4e56-9e1f-9b1194385c78']);
    expect(db.logical).not.toHaveBeenCalled();
    expect((await loadModelRoutingSettings()).catalogMode).toBe('channels');
  });
  it('restores historical jobs using their actual saved channel without re-routing', () => {
    const saved = { id: 'history', provider: 'custom-6a4cffde-3afe-4e56-9e1f-9b1194385c78', model: 'gpt-image-1', prompt: 'cup', negPrompt: '', style: 'default', width: 2048, height: 2048, quality: 'high', storageDir: '', jobPayload: JSON.stringify({ provider: 'custom-6a4cffde-3afe-4e56-9e1f-9b1194385c78', model: 'gpt-image-1', logicalModel: 'old-alias', resolution: '2k', qualityOverride: true }) };
    const restored = taskRequestFromRecord(saved);
    expect(restored).toMatchObject({ provider: 'custom-6a4cffde-3afe-4e56-9e1f-9b1194385c78', model: 'gpt-image-1', resolution: '2k', qualityOverride: true });
    expect(restored).not.toHaveProperty('logicalModel');
  });
});
