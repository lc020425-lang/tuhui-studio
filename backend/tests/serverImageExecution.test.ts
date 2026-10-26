import type * as ActualImageStorage from '../src/services/imageStorage';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const provider = 'custom-8813191f-f131-4f8d-980c-3df6042d48b4';
const mocks = vi.hoisted(() => ({
  configFind: vi.fn(), imageFind: vi.fn(), imageUpdateMany: vi.fn(), transaction: vi.fn(),
  userKey: vi.fn(), execution: vi.fn(), sharedKey: vi.fn(), save: vi.fn(), remove: vi.fn(),
}));
vi.mock('../src/utils/prisma', () => ({ prisma: {
  apiConfig: { findUnique: mocks.configFind },
  generatedImage: { findUnique: mocks.imageFind, updateMany: mocks.imageUpdateMany },
  $transaction: mocks.transaction,
} }));
vi.mock('../src/utils/apiKeyCrypto', () => ({ decryptApiKey: () => mocks.sharedKey(), decryptProxyUrl: () => '' }));
vi.mock('../src/services/userImageApiKeys', () => ({
  getUserImageApiKey: mocks.userKey,
  getUserImageExecution: mocks.execution,
}));
vi.mock('../src/services/imageStorage', async original => ({
  ...await original<typeof ActualImageStorage>(),
  getUploadDirectory: () => './uploads', getImageStorage: () => ({ save: mocks.save, remove: mocks.remove }),
}));
vi.mock('../src/services/usageStats', () => ({ recordGenerationSuccess: vi.fn() }));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { resolveImageProvider, runGenerationAttempt } from '../src/services/generationRunner';
import { getProvider } from '../src/services/aiProviders';
import { ProviderGenerationError } from '../src/services/aiProviders/types';

const textToImage = { hasSourceImage: false, hasMask: false, hasStrength: false };
const task = {
  id: 'task-1', status: 'pending', userId: 'owner-1', provider, model: 'gpt-image-2', prompt: 'A cup',
  negPrompt: '', style: 'default', width: 1024, height: 1024, quality: 'medium', storageDir: './uploads',
  attempts: 0, execution: 'server',
  jobPayload: JSON.stringify({ prompt: 'A cup', negPrompt: '', provider, model: 'gpt-image-2', style: 'default', width: 1024, height: 1024, quality: 'medium' }),
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.configFind.mockResolvedValue({
    provider, isActive: true, apiProtocol: 'openai-images', apiKey: 'encrypted', proxyUrl: null,
    baseUrl: 'https://images.example/v1', models: '["gpt-image-2"]',
    capabilities: JSON.stringify({ 'gpt-image-2': { textToImage: true, imageToImage: true } }),
  });
  mocks.sharedKey.mockReturnValue('');
  mocks.userKey.mockResolvedValue('owner-key');
  mocks.execution.mockResolvedValue('browser');
  mocks.imageFind.mockImplementation(async ({ select }: { select: Record<string, boolean> }) => (
    select.imageUrl ? { imageUrl: '', thumbnailUrl: '' } : select.provider ? { ...task } : { status: 'running' }
  ));
  mocks.imageUpdateMany.mockResolvedValue({ count: 1 });
  mocks.transaction.mockImplementation(async action => action({ generatedImage: { updateMany: mocks.imageUpdateMany } }));
  mocks.save.mockResolvedValue({ imageUrl: '/uploads/task-1.png', thumbnailUrl: '/uploads/thumbnails/task-1.webp' });
});
afterEach(() => vi.unstubAllGlobals());

describe('per-account image execution', () => {
  it('runs new requests on the server even for a legacy browser account, using its own key', async () => {
    expect(await resolveImageProvider(provider, 'gpt-image-2', textToImage, 'owner-1'))
      .toMatchObject({ apiKey: 'owner-key' });
    mocks.execution.mockResolvedValue('server');
    expect(await resolveImageProvider(provider, 'gpt-image-2', textToImage, 'owner-1'))
      .toMatchObject({ apiKey: 'owner-key' });
  });

  it('resolves only server credentials without a browser-direct flag', async () => {
    const resolved = await resolveImageProvider(provider, 'gpt-image-2', textToImage, 'owner-1', 'server');
    expect(resolved.apiKey).toBe('owner-key');
    expect(resolved).not.toHaveProperty('browserDirect');
  });

  it('falls back to the shared group key on the server when the account has none', async () => {
    mocks.userKey.mockResolvedValue('');
    mocks.sharedKey.mockReturnValue('shared-key');
    expect(await resolveImageProvider(provider, 'gpt-image-2', textToImage, 'owner-1'))
      .toMatchObject({ apiKey: 'shared-key' });
  });
});

describe('server-side attempt with the owner key', () => {
  it('calls the upstream with the owner key, records completion time and drops the payload', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: 'aW1n' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })));
    await runGenerationAttempt({ generationId: 'task-1', schemaVersion: 1 });
    const headers = vi.mocked(fetch).mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer owner-key');
    const completion = mocks.imageUpdateMany.mock.calls.find(([update]) => update.data.status === 'completed')?.[0];
    expect(completion.data).toMatchObject({ jobPayload: '{}', completedAt: expect.any(Date) });
  });

  it('never lets the queue resend a request that reached the upstream unless the provider says so', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('socket hang up'); }));
    const failure = await runGenerationAttempt({ generationId: 'task-1', schemaVersion: 1 }).catch(error => error);
    expect(failure).toBeInstanceOf(ProviderGenerationError);
    expect(failure).toMatchObject({ message: 'socket hang up', diagnostics: { retryable: false } });
  });
});

describe('worker native mask capability revalidation', () => {
  it.each(['doubao', 'gemini', 'aicat', 'custom-disabled'])('does not call the upstream for unsupported %s masks', async name => {
    const providerName = name === 'custom-disabled' ? provider : name;
    const model = name === 'custom-disabled' ? task.model : getProvider(name).availableModels()[0];
    const request = { ...JSON.parse(task.jobPayload), provider: providerName, model, sourceImage: 'data:image/png;base64,c291cmNl', mask: 'data:image/png;base64,bWFzaw==' };
    mocks.imageFind.mockImplementation(async ({ select }) => select.provider ? { ...task, provider: providerName, model, jobPayload: JSON.stringify(request) } : { status: 'running' });
    mocks.configFind.mockResolvedValue({ provider: providerName, isActive: true, apiProtocol: 'openai-images', apiKey: 'fixture', models: JSON.stringify([model]), capabilities: JSON.stringify({ [model]: { textToImage: true, imageToImage: true, strength: false, maskEditing: false } }) });
    const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
    await expect(runGenerationAttempt({ generationId: task.id, schemaVersion: 1 })).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('蒙版') });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it.each([true, undefined])('sends masks for enabled and legacy custom channels (%s)', async maskEditing => {
    const capability = { textToImage: true, imageToImage: true, strength: false, ...(maskEditing === undefined ? {} : { maskEditing }) };
    const config = await mocks.configFind();
    mocks.configFind.mockResolvedValue({ ...config, capabilities: JSON.stringify({ [task.model]: capability }) });
    const payload = { ...JSON.parse(task.jobPayload), sourceImage: 'data:image/png;base64,c291cmNl', mask: 'data:image/png;base64,bWFzaw==' };
    mocks.imageFind.mockImplementation(async ({ select }) => select.imageUrl ? { imageUrl: '', thumbnailUrl: '' } : select.provider ? { ...task, jobPayload: JSON.stringify(payload) } : { status: 'running' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: 'aW1n' }] }), { status: 200, headers: { 'content-type': 'application/json' } })));
    await runGenerationAttempt({ generationId: task.id, schemaVersion: 1 });
    expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain('/images/edits');
    const body = vi.mocked(fetch).mock.calls[0][1]?.body as FormData;
    expect(body.get('mask')).toBeInstanceOf(Blob);
    expect(mocks.save).toHaveBeenCalledOnce();
  });
});


describe('guided mask editing through the worker', () => {
  it.each([true, false])('guides a selected right-hand region and preserves every unselected pixel (native capability: %s)', async maskEditing => {
    const config = await mocks.configFind();
    mocks.configFind.mockResolvedValue({ ...config, capabilities: JSON.stringify({ [task.model]: { textToImage: true, imageToImage: true, maskEditing } }) });
    const source = await sharp(Buffer.from('<svg width="512" height="512"><rect width="512" height="512" fill="white"/><rect x="64" y="192" width="128" height="128" fill="red"/><rect x="320" y="192" width="128" height="128" fill="red"/></svg>')).png().toBuffer();
    const pixels = Buffer.alloc(512 * 512 * 4, 255);
    for (let y = 192; y < 320; y++) for (let x = 320; x < 448; x++) pixels[(y * 512 + x) * 4 + 3] = 0;
    const mask = await sharp(pixels, { raw: { width: 512, height: 512, channels: 4 } }).png().toBuffer();
    const upstreamImage = await sharp({ create: { width: 256, height: 256, channels: 4, background: '#00ff00' } }).png().toBuffer();
    const dataUrl = (bytes: Buffer) => 'data:image/png;base64,' + bytes.toString('base64');
    const payload = { ...JSON.parse(task.jobPayload), sourceImage: dataUrl(source), mask: dataUrl(mask), maskMode: 'guided' };
    mocks.imageFind.mockImplementation(async ({ select }) => select.imageUrl ? { imageUrl: '', thumbnailUrl: '' } : select.provider ? { ...task, jobPayload: JSON.stringify(payload) } : { status: 'running' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: upstreamImage.toString('base64') }] }), { headers: { 'content-type': 'application/json' } })));
    await runGenerationAttempt({ generationId: task.id, schemaVersion: 1 });
    expect(fetch).toHaveBeenCalledOnce();
    const body = vi.mocked(fetch).mock.calls[0][1]?.body as FormData;
    expect(body.get('mask')).toBeNull();
    expect(body.get('prompt')).toContain('标注');
    const [id, result, size] = mocks.save.mock.calls[0];
    expect(id).toContain(task.id);
    expect(size).toMatchObject({ width: 512, height: 512, preserveOriginal: true });
    const output = await sharp(Buffer.from(result.imageUrl.split(',')[1], 'base64')).ensureAlpha().raw().toBuffer();
    const original = await sharp(source).ensureAlpha().raw().toBuffer();
    expect(output.length).toBe(original.length);
    let changedOutside = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] === 255 && !output.subarray(i, i + 4).equals(original.subarray(i, i + 4))) changedOutside++;
    expect(changedOutside).toBe(0);
    expect([...output.subarray((256 * 512 + 384) * 4, (256 * 512 + 384) * 4 + 4)]).toEqual([0, 255, 0, 255]);
    const completion = mocks.imageUpdateMany.mock.calls.find(([update]) => update.data.status === 'completed')?.[0];
    expect(completion.data).toMatchObject({ width: 512, height: 512 });
  });
});
