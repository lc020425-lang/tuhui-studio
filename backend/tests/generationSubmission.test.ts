import type * as ActualGenerationRunner from '../src/services/generationRunner';
import type * as ActualImageChatHistory from '../src/services/imageChatHistory';
import type * as ActualAiProviders from '../src/services/aiProviders';
import type * as ActualGenerationQuota from '../src/services/generationQuota';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelCapabilities } from '../src/services/aiProviders/types';

const mocks = vi.hoisted(() => ({
  resolveImageProvider: vi.fn(),
  resolveGenerationSeed: vi.fn(),
  enqueue: vi.fn(),
  assertAvailable: vi.fn(),
  create: vi.fn(),
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  transaction: vi.fn(),
  reserveGenerationSlot: vi.fn(),
  releaseGenerationSlot: vi.fn(),
  recordGenerationFailure: vi.fn(),
  presetFind: vi.fn(),
  providerFind: vi.fn(),
  providerCapabilities: vi.fn(),
  generate: vi.fn(),
  save: vi.fn(),
  userFind: vi.fn(),
  chatFind: vi.fn(), chatTurns: vi.fn(), chatUpdate: vi.fn(), chatSessionUpdate: vi.fn(),
  readChatImage: vi.fn(), chatImageBytes: vi.fn(), saveChatImage: vi.fn(),
}));

vi.mock('../src/services/generationRunner', async importOriginal => ({
  ...await importOriginal<typeof ActualGenerationRunner>(),
  resolveImageProvider: mocks.resolveImageProvider,
  resolveGenerationSeed: mocks.resolveGenerationSeed,
}));
vi.mock('../src/queue/generationQueue', () => ({
  enqueueGenerationJob: mocks.enqueue,
  assertGenerationAvailable: mocks.assertAvailable,
  GENERATION_JOB_SCHEMA_VERSION: 1,
}));
vi.mock('../src/utils/prisma', () => ({
  prisma: {
    generatedImage: {
      create: mocks.create,
      findFirst: mocks.findFirst,
      findUnique: mocks.findUnique,
      updateMany: mocks.updateMany,
    },
    $transaction: mocks.transaction,
    siteConfig: { findUnique: mocks.presetFind },
    apiConfig: { findUnique: mocks.providerFind },
    user: { findUnique: mocks.userFind },
    imageChatTurn: { findFirst: mocks.chatFind, findMany: mocks.chatTurns, updateMany: mocks.chatUpdate },
  },
}));
vi.mock('../src/services/imageChatHistory', async importOriginal => ({
  ...await importOriginal<typeof ActualImageChatHistory>(),
  readStoredImageBase64: mocks.readChatImage,
  storedImageBytes: mocks.chatImageBytes,
  saveImageChatImage: mocks.saveChatImage,
}));
vi.mock('../src/services/generationQuota', async importOriginal => ({
  ...await importOriginal<typeof ActualGenerationQuota>(),
  reserveGenerationSlot: mocks.reserveGenerationSlot,
  releaseGenerationSlot: mocks.releaseGenerationSlot,
  localDayBounds: () => ({ date: '2026-09-18' }),
}));
vi.mock('../src/services/usageStats', () => ({
  recordGenerationFailure: mocks.recordGenerationFailure,
  recordGenerationSuccess: vi.fn(),
}));
vi.mock('../src/services/imageStorage', () => ({
  getUploadDirectory: () => 'E:/draw-v0.2.1/backend/uploads',
  storageDirectoryForRecord: () => './uploads',
  getImageStorage: () => ({ save: mocks.save, saveStudyReference: async () => null, remove: async () => ({ failedPaths: [] }) }),
}));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('../src/utils/apiKeyCrypto', () => ({ decryptApiKey: () => 'test-key', decryptProxyUrl: () => '' }));
vi.mock('../src/services/aiProviders', () => ({
  supportedProviderNames: ['openai'],
  normalizeProviderName: (value: string) => value.trim().toLowerCase(),
  isSupportedProvider: (value: string) => value === 'openai',
  isCustomProviderName: (value: string) => value.startsWith('custom-'),
  normalizeCustomApiProtocol: (value: string) => value,
  parseCustomModelCapabilities: () => ({}),
  resolveProviderApiKey: (_provider: string, key: string) => key,
  CustomOpenAICompatibleProvider: class {
    generate = mocks.generate;
    getModelCapabilities = mocks.providerCapabilities;
  },
}));
vi.mock('../src/middleware/rateLimits', () => ({ videoImageUploadRateLimit: (_req: unknown,_res:unknown,next:()=>void)=>next(), generateRateLimit: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../src/middleware/auth', () => ({
  userAuthMiddleware: (req: { userId?: string }, _res: unknown, next: () => void) => { req.userId = 'user-1'; next(); },
  requireAnyUserPermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../src/services/imageLifecycle', () => ({ setImagesKept: vi.fn() }));

import { generateImage, GenerateImageRequest } from '../src/services/generation';
import { resolveImageModelPreset } from '../src/services/imageModelPresets';
import { HttpError } from '../src/utils/httpError';
import { requestFingerprint } from '../src/services/requestFingerprint';
const fixtureRequestHash = () => requestFingerprint({ ...request, negPrompt: request.negPrompt || '', style: request.style || 'default', width: request.width ?? 1024, height: request.height ?? 1024, limitFileSize: false, sourceImage: '', mask: '', action: 'workspace', execution: 'server' });
import { runGenerationAttempt } from '../src/services/generationRunner';
import { generateRouter } from '../src/routes/generate';

const request: GenerateImageRequest = {
  prompt: '主图：白色背景保温杯',
  negPrompt: '',
  provider: 'custom-demo-provider',
  model: 'demo-image-1',
  style: 'default',
  width: 1024,
  height: 1024,
  quality: 'standard',
};

const capabilities: ModelCapabilities = { textToImage: true, imageToImage: true, strength: true };
const resolvedProvider = {
  providerName: 'custom-demo-provider', model: 'demo-image-1', provider: {},
  apiKey: 'test-key', baseUrl: null, proxyUrl: null, capabilities, apiProtocol: 'openai-images',
};
const configuredPreset = {
  'demo-image-1': { sizes: { '16:9': { width: 2048, height: 1152 } }, quality: 'high', strength: 0.65, qualities: ['low', 'medium', 'high', 'standard', 'hd'] },
};

function dispatchGenerate(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = { method: 'POST', url: '/', originalUrl: '/', body, query: {}, params: {}, headers: {}, ip: '127.0.0.1', get: () => undefined };
    const res = {
      statusCode: 200,
      status(code: number) { this.statusCode = code; return this; },
      json(value: unknown) { resolve({ status: this.statusCode, body: value as Record<string, unknown> }); return this; },
    };
    (generateRouter as unknown as { handle: (r: unknown, s: unknown, next: (err?: Error & { statusCode?: number }) => void) => void }).handle(req, res, (error) => {
      if (error) res.status(error.statusCode || 500).json({ error: error.message });
      else reject(new Error('Generation route was not handled'));
    });
  });
}

describe('generation submission', () => {
  it('rejects new submissions through the retired logical provider before reserving quota', async () => {
    await expect(generateImage({ ...request, provider: 'logical', model: 'old-alias' }, '', 'user-1')).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.reserveGenerationSlot).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
  it('does not register any browser execution endpoint', () => {
    expect(generateRouter.stack.filter(layer => layer.route).map(layer => layer.route.path).some(path => path.includes('/browser/'))).toBe(false);
  });
  it('looks up a lost submission by its current owner and idempotency key', async () => {
    const route = generateRouter.stack.find(layer => layer.route?.path === '/by-idempotency/:key')?.route;
    expect(route).toBeDefined();
    mocks.findUnique.mockResolvedValue({ id: 'accepted-id' });
    const setHeader = vi.fn();
    const result = await new Promise((resolve, reject) => route!.stack.at(-1)!.handle({ params: { key: 'original-request-key' }, userId: 'user-1' }, { json: resolve, setHeader }, reject));
    expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(result).toEqual({ id: 'accepted-id' });
    expect(mocks.findUnique).toHaveBeenCalledWith({ where: { userId_idempotencyKey: { userId: 'user-1', idempotencyKey: 'original-request-key' } }, select: { id: true } });
  });

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.assertAvailable.mockResolvedValue(undefined);
    mocks.resolveImageProvider.mockResolvedValue(resolvedProvider);
    mocks.presetFind.mockResolvedValue(null);
    mocks.providerCapabilities.mockReturnValue(capabilities);
    mocks.providerFind.mockResolvedValue({ isActive: true, models: '["demo-image-1"]', apiKey: 'test-key', baseUrl: null, apiProtocol: 'openai-images' });
    mocks.userFind.mockRejectedValue(new Error('生图凭据必须使用平台通道，不得读取个人密钥'));
    mocks.resolveGenerationSeed.mockReturnValue(4242);
    mocks.reserveGenerationSlot.mockResolvedValue({ allowPublic: true });
    mocks.findFirst.mockResolvedValue(null);
    mocks.transaction.mockImplementation(async (action: (tx: unknown) => Promise<unknown>) => action({
      generatedImage: {
        create: mocks.create,
        findUnique: mocks.findUnique,
        updateMany: mocks.updateMany,
      },
      dailyGenerationQuota: { updateMany: vi.fn() },
      userDailyGenerationQuota: { updateMany: vi.fn() },
      imageChatTurn: { updateMany: mocks.chatUpdate },
      imageChatSession: { updateMany: mocks.chatSessionUpdate },
    }));
  });

  it('persists guided mask mode through the HTTP route without requiring native mask support', async () => {
    const source = await sharp({ create: { width: 32, height: 32, channels: 4, background: 'red' } }).png().toBuffer();
    const pixels = Buffer.alloc(32 * 32 * 4, 255); pixels[3] = 0;
    const mask = await sharp(pixels, { raw: { width: 32, height: 32, channels: 4 } }).png().toBuffer();
    const dataUrl = (value: Buffer) => 'data:image/png;base64,' + value.toString('base64');
    mocks.resolveImageProvider.mockResolvedValue({ ...resolvedProvider, apiProtocol: 'gemini', capabilities: { ...capabilities, maskEditing: false } });
    const response = await dispatchGenerate({ ...request, sourceImage: dataUrl(source), mask: dataUrl(mask), maskMode: 'guided' });
    expect(response.status).toBe(200);
    const task = mocks.create.mock.calls[0][0].data;
    expect(JSON.parse(task.jobPayload)).toMatchObject({ maskMode: 'guided', sourceImage: dataUrl(source), mask: dataUrl(mask) });
    expect(mocks.resolveImageProvider.mock.calls[0][2]).toMatchObject({ hasSourceImage: true, hasMask: true, maskMode: 'guided' });
  });

  it('rejects invalid guided mask inputs before quota reservation or queueing', async () => {
    const source = await sharp({ create: { width: 32, height: 32, channels: 4, background: 'red' } }).png().toBuffer();
    const opaque = await sharp({ create: { width: 32, height: 32, channels: 4, background: 'white' } }).png().toBuffer();
    const dataUrl = (value: Buffer) => 'data:image/png;base64,' + value.toString('base64');
    await expect(generateImage({ ...request, maskMode: 'guided', sourceImage: dataUrl(source), mask: dataUrl(opaque) }, '', 'user-1')).rejects.toThrow('涂抹');
    expect(mocks.reserveGenerationSlot).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
    const response = await dispatchGenerate({ ...request, maskMode: 'unknown', sourceImage: dataUrl(source), mask: dataUrl(opaque) });
    expect(response.status).toBe(400);
    await expect(generateImage({ ...request, maskMode: 'guided' }, '', 'user-1')).rejects.toThrow('原图和蒙版');
    await expect(generateImage({ ...request, maskMode: 'guided', sourceImage: dataUrl(source), mask: dataUrl(opaque), limitFileSize: true }, '', 'user-1')).rejects.toThrow('无损');
  });

  it('links a chat task before enqueue and completes only its selected signed branch', async () => {
    mocks.chatUpdate.mockResolvedValue({ count: 1 });
    const result = await generateImage({ ...request, chatTurnId: 'chat-turn' }, '', 'user-1');
    const record = mocks.create.mock.calls[0][0].data;
    expect(mocks.chatUpdate.mock.invocationCallOrder[0]).toBeLessThan(mocks.enqueue.mock.invocationCallOrder[0]);
    expect(JSON.parse(record.jobPayload).chatTurnId).toBe('chat-turn');
    mocks.providerFind.mockResolvedValue({ isActive: true, models: '["demo-image-1"]', apiKey: 'test-key', baseUrl: null, apiProtocol: 'gemini' });
    mocks.findUnique.mockResolvedValue(record);
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.chatFind.mockResolvedValue({ id: 'chat-turn', sessionId: 'session', parentTurnId: 'parent', status: 'pending', userText: 'add a hat', referenceImages: '[{"url":"/uploads/ref.png","mimeType":"image/png","accessToken":"token"}]', aspectRatio: '16:9', imageSize: '4K' });
    mocks.chatTurns.mockResolvedValue([
      { id: 'parent', parentTurnId: null, status: 'completed', userText: 'cat', referenceImages: '[]', modelParts: '[{"text":"hidden","thought":true,"thoughtSignature":"sig-thought"},{"storedImage":{"url":"/uploads/parent.png","mimeType":"image/png"},"thoughtSignature":"sig-parent"}]' },
      { id: 'sibling', parentTurnId: null, status: 'completed', userText: 'wrong branch', referenceImages: '[]', modelParts: '[]' },
    ]);
    mocks.chatImageBytes.mockResolvedValue(5);
    mocks.readChatImage.mockImplementation(async (url: string) => Buffer.from(url).toString('base64'));
    mocks.saveChatImage.mockResolvedValue('/uploads/image-chat/session/draft.png');
    const parts = [
      { inlineData: { mimeType: 'image/png', data: 'ZHJhZnQ=' }, thought: true, thoughtSignature: 'draft-sig' },
      { text: 'done' },
      { inlineData: { mimeType: 'image/png', data: 'ZmluYWw=' }, thoughtSignature: 'final-sig' },
    ];
    mocks.generate.mockResolvedValue({ imageUrl: 'data:image/png;base64,ZmluYWw=', duration: 10, modelParts: parts });
    mocks.save.mockResolvedValue({ imageUrl: '/uploads/result.png', thumbnailUrl: '/uploads/result-thumb.png' });
    await runGenerationAttempt({ generationId: result.id, schemaVersion: 1 });
    const options = mocks.generate.mock.calls[0][0];
    expect(options).toMatchObject({ imageSize: '4K', aspectRatio: '16:9', sourceImage: undefined });
    expect(options.geminiContents).toEqual([
      { role: 'user', parts: [{ text: 'cat' }] },
      { role: 'model', parts: [{ text: 'hidden', thought: true, thoughtSignature: 'sig-thought' }, { inlineData: { mimeType: 'image/png', data: Buffer.from('/uploads/parent.png').toString('base64') }, thoughtSignature: 'sig-parent' }] },
      { role: 'user', parts: [{ text: 'add a hat' }, { inlineData: { mimeType: 'image/png', data: Buffer.from('/uploads/ref.png').toString('base64') } }] },
    ]);
    expect(mocks.save.mock.calls[0][2].preserveOriginal).toBe(true);
    const completed = mocks.chatUpdate.mock.calls.find(([input]) => input.data.status === 'completed')![0].data;
    expect(completed.modelText).toBe('done');
    expect(JSON.parse(completed.modelParts)).toEqual([
      { storedImage: { url: '/uploads/image-chat/session/draft.png', mimeType: 'image/png' }, thought: true, thoughtSignature: 'draft-sig' },
      { text: 'done' },
      { storedImage: { url: '/uploads/result.png', mimeType: 'image/png' }, thoughtSignature: 'final-sig' },
    ]);
    expect(mocks.saveChatImage).toHaveBeenCalledTimes(1);
    expect(mocks.reserveGenerationSlot).toHaveBeenCalledTimes(1);
  });

  it('queues new requests on the server', async () => {
    const result = await generateImage(request, '127.0.0.1', 'user-1');
    expect(result.pending).toBe(true);
    expect(result.execution).not.toBe('browser');
    expect(mocks.resolveImageProvider).toHaveBeenCalledWith(request.provider, request.model, expect.any(Object), 'user-1', 'server');
    expect(mocks.reserveGenerationSlot).toHaveBeenCalledOnce();
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ execution: 'server', status: 'pending', userId: 'user-1' }) }));
    expect(mocks.assertAvailable).toHaveBeenCalledOnce();
    expect(mocks.enqueue).toHaveBeenCalledOnce();
  });

  it.each([true, false])('enforces the persisted byte limit with the current upscale policy (%s)', async upscale => {
    const response = await dispatchGenerate({ ...request, limitFileSize: true });
    expect(response.status).toBe(200);
    const record = mocks.create.mock.calls[0][0].data;
    expect(JSON.parse(record.jobPayload).limitFileSize).toBe(true);
    mocks.findUnique.mockResolvedValue(record);
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.generate.mockResolvedValue({ imageUrl: 'data:image/png;base64,YQ==', duration: 10 });
    mocks.save.mockResolvedValue({ imageUrl: '/uploads/limited.jpg', thumbnailUrl: '/uploads/thumbnails/limited.webp' });
    mocks.presetFind.mockResolvedValue({ value: String(upscale) });
    await runGenerationAttempt({ generationId: response.body.id, schemaVersion: 1 });
    expect(mocks.save).toHaveBeenCalledWith(expect.any(String), expect.any(Object), { width: 1024, height: 1024, limitFileSize: true, upscale });
    expect(mocks.generate.mock.calls[0][0]).not.toHaveProperty('limitFileSize');
  });

  it('路由校验并持久化 background / inputFidelity / moderation，并拦截透明底+JPEG', async () => {
    const badCombo = await dispatchGenerate({
      ...request, background: 'transparent', outputFormat: 'jpeg',
    });
    expect(badCombo.status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();

    const badValue = await dispatchGenerate({
      ...request, background: 'obsolete-background',
    });
    expect(badValue.status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();

    const response = await dispatchGenerate({
      ...request,
      background: 'transparent',
      inputFidelity: 'high',
      moderation: 'low',
      outputFormat: 'webp',
      outputCompression: 85,
      responseFormat: 'b64_json',
    });
    expect(response.status).toBe(200);
    const payload = JSON.parse(mocks.create.mock.calls[0][0].data.jobPayload);
    expect(payload).toMatchObject({
      background: 'transparent',
      inputFidelity: 'high',
      moderation: 'low',
      outputFormat: 'webp',
      outputCompression: 85,
      responseFormat: 'b64_json',
      seed: 4242,
    });
    expect(mocks.resolveGenerationSeed).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('路由继续兼容显式 seed，与 GPT 原生参数并行生效', async () => {
    mocks.resolveGenerationSeed.mockImplementation((seed: number) => seed);
    const response = await dispatchGenerate({ ...request, background: 'transparent', seed: 12_345 });
    expect(response.status).toBe(200);
    expect(JSON.parse(mocks.create.mock.calls[0][0].data.jobPayload)).toMatchObject({ background: 'transparent', seed: 12_345 });
    expect(mocks.resolveGenerationSeed).toHaveBeenCalledExactlyOnceWith(12_345);
  });

  it('rejects a malformed byte limit before creating or charging a task', async () => {
    const response = await dispatchGenerate({ ...request, limitFileSize: 'yes' });
    expect(response.status).toBe(400);
    expect(mocks.reserveGenerationSlot).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('persists the durable task payload before enqueueing the worker job', async () => {
    const result = await generateImage(request, '127.0.0.1', 'user-1');

    expect(result).toMatchObject({ imageUrl: '', duration: 0, pending: true });
    expect(result.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(mocks.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: result.id,
        status: 'pending',
        provider: 'custom-demo-provider',
        model: 'demo-image-1',
        schemaVersion: 1,
        idempotencyKey: null,
        jobPayload: expect.stringContaining('"seed":4242'),
      }),
    });
    expect(mocks.enqueue).toHaveBeenCalledWith(result.id, 1);
    expect(mocks.enqueue.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.create.mock.invocationCallOrder[0]);
    expect(mocks.resolveGenerationSeed).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('returns the original task for a repeated idempotency key', async () => {
    mocks.findFirst.mockResolvedValue({
      id: 'existing-task',
      requestHash: fixtureRequestHash(),
      status: 'completed',
      imageUrl: '/uploads/existing.png',
      isPublic: true,
      accessToken: '',
      duration: 512,
    });

    const result = await generateImage({ ...request, idempotencyKey: 'sku-42-main' }, '127.0.0.1', 'user-1');

    expect(result).toEqual({ id: 'existing-task', imageUrl: '/uploads/existing.png', duration: 512, pending: false });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.resolveGenerationSeed).not.toHaveBeenCalled();
  });

  it('snapshots user quality with admin dimensions, semantic aspectRatio, and safe strength before enqueue', async () => {
    mocks.presetFind.mockResolvedValue({ value: JSON.stringify(configuredPreset) });
    await generateImage({ ...request, model: 'DEMO-IMAGE-1', aspectRatio: '16:9', width: 512, height: 512, quality: 'low', strength: 0.1, seed: 7, sourceImage: 'data:image/png;base64,YQ==' }, '', 'user-1');
    const data = mocks.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ width: 2048, height: 1152, quality: 'low', model: 'demo-image-1' });
    expect(JSON.parse(data.jobPayload)).toMatchObject({
      width: 2048,
      height: 1152,
      aspectRatio: '16:9',
      requestedWidth: 2048,
      requestedHeight: 1152,
      quality: 'low',
      strength: 0.65,
      seed: 4242,
    });
    expect(mocks.resolveGenerationSeed).toHaveBeenCalledWith(undefined);
    expect(mocks.presetFind).toHaveBeenCalledWith({ where: { key: 'image_model_presets:custom-demo-provider' }, select: { value: true } });
    expect(mocks.enqueue.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.create.mock.invocationCallOrder[0]);
  });

  it.each([
    { ratio: { aspectRatio: '16:9' as const }, expectedAspectRatio: '16:9', width: 2048, height: 1152 },
    { ratio: { customAspectRatio: '21:9' }, expectedAspectRatio: '21:9', width: 2352, height: 1008 },
  ])('replays the concrete snapshot on every worker retry even if presets change: $ratio', async ({ ratio, expectedAspectRatio, width, height }) => {
    mocks.presetFind.mockResolvedValue({ value: JSON.stringify(configuredPreset) });
    const result = await generateImage({ ...request, quality: undefined, ...ratio, sourceImage: 'data:image/png;base64,YQ==' }, '', 'user-1');
    const record = mocks.create.mock.calls[0][0].data;
    mocks.presetFind.mockClear().mockRejectedValue(new Error('Admin replaced or removed presets'));
    mocks.findUnique.mockResolvedValue(record);
    mocks.updateMany.mockResolvedValue({ count: 1 });
    mocks.generate.mockRejectedValueOnce(new Error('Retry this provider attempt')).mockResolvedValue({ imageUrl: 'data:image/png;base64,YQ==', duration: 10 });
    mocks.save.mockResolvedValue({ imageUrl: '/uploads/result.png', thumbnailUrl: '/uploads/result-thumb.png' });
    await expect(runGenerationAttempt({ generationId: result.id, schemaVersion: 1 })).rejects.toThrow('Retry this provider attempt');
    await runGenerationAttempt({ generationId: result.id, schemaVersion: 1 });
    expect(mocks.generate).toHaveBeenCalledTimes(2);
    for (const [options] of mocks.generate.mock.calls) {
      expect(options).toMatchObject({ width, height, aspectRatio: expectedAspectRatio, quality: 'high', strength: 0.65, seed: 4242 });
    }
    // Output processing is live policy; generation tuning must remain the accepted snapshot.
    expect(mocks.presetFind).toHaveBeenCalledExactlyOnceWith({
      where: { key: 'image_upscale_enabled' }, select: { value: true },
    });
    expect(mocks.save).toHaveBeenCalledWith(expect.any(String), expect.any(Object), { width, height, upscale: true });
  });

  it.each(['1:1', '16:9', '9:16'] as const)('uses fallback tuning for %s without requiring legacy pixel parameters', async aspectRatio => {
    const expected = resolveImageModelPreset('custom-demo-provider', 'demo-image-1', aspectRatio, {});
    const { width: _width, height: _height, quality: _quality, ...ratioRequest } = request;
    await generateImage({ ...ratioRequest, aspectRatio, seed: 7 }, '', 'user-1');
    expect(JSON.parse(mocks.create.mock.calls[0][0].data.jobPayload)).toMatchObject({
      width: expected.width,
      height: expected.height,
      aspectRatio,
      requestedWidth: expected.width,
      requestedHeight: expected.height,
      quality: 'medium',
      seed: 4242,
    });
  });

  it.each(['doubao', 'gemini', 'aicat'])('rejects native %s masks before quota reservation and task creation', async providerName => {
    const actual = await vi.importActual<typeof ActualAiProviders>('../src/services/aiProviders');
    const adapter = actual.getProvider(providerName);
    const model = adapter.availableModels()[0];
    mocks.resolveImageProvider.mockResolvedValue({ ...resolvedProvider, providerName, model, capabilities: adapter.getModelCapabilities(model) });
    await expect(generateImage({ ...request, provider: providerName, model, width: undefined, height: undefined, quality: undefined, aspectRatio: '1:1', sourceImage: 'data:image/png;base64,c291cmNl', mask: 'data:image/png;base64,bWFzaw==' }, '127.0.0.1', 'user-1')).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.reserveGenerationSlot).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
  it.each([false, true])('honors custom mask capability %s before reservation', async maskEditing => {
    mocks.resolveImageProvider.mockResolvedValue({ ...resolvedProvider, capabilities: { ...capabilities, maskEditing } });
    const result = generateImage({ ...request, width: undefined, height: undefined, quality: undefined, aspectRatio: '1:1', sourceImage: 'data:image/png;base64,c291cmNl', mask: 'data:image/png;base64,bWFzaw==' }, '127.0.0.1', 'user-1');
    if (maskEditing) {
      await expect(result).resolves.toMatchObject({ pending: true });
      expect(mocks.create).toHaveBeenCalledOnce();
    } else {
      await expect(result).rejects.toMatchObject({ statusCode: 400 });
      expect(mocks.reserveGenerationSlot).not.toHaveBeenCalled();
      expect(mocks.create).not.toHaveBeenCalled();
    }
  });

  it('rejects a disabled ratio before quota reservation or enqueue', async () => {
    mocks.presetFind.mockResolvedValue({ value: JSON.stringify(configuredPreset) });
    await expect(generateImage({ ...request, aspectRatio: '1:1' }, '', 'user-1')).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.reserveGenerationSlot).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it.each([false, true])('drops preset strength unless both source and strength capability are present (source=%s)', async hasSource => {
    mocks.presetFind.mockResolvedValue({ value: JSON.stringify(configuredPreset) });
    mocks.resolveImageProvider.mockResolvedValue({ ...resolvedProvider, capabilities: { ...capabilities, strength: !hasSource } });
    await generateImage({ ...request, aspectRatio: '16:9', strength: 0.9, ...(hasSource ? { sourceImage: 'data:image/png;base64,YQ==' } : {}) }, '', 'user-1');
    expect(JSON.parse(mocks.create.mock.calls[0][0].data.jobPayload)).not.toHaveProperty('strength');
  });

  it('still rejects unsupported image editing after selecting effective preset tuning', async () => {
    mocks.resolveImageProvider.mockResolvedValue({ ...resolvedProvider, capabilities: { ...capabilities, imageToImage: false, strength: false } });
    await expect(generateImage({ ...request, aspectRatio: '1:1', sourceImage: 'data:image/png;base64,YQ==' }, '', 'user-1')).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('preserves approved legacy tuning and seed after checking model permissions', async () => {
    mocks.resolveGenerationSeed.mockImplementation((seed: number) => seed);
    mocks.presetFind.mockResolvedValue({ value: JSON.stringify({ 'demo-image-1': { sizes: { '1:1': { width: 512, height: 512 } }, quality: 'hd' } }) });
    const legacy = { ...request, width: 512, height: 512, quality: 'hd', strength: 0.2, seed: 123, sourceImage: 'data:image/png;base64,YQ==' };
    await generateImage(legacy, '', 'user-1');
    expect(JSON.parse(mocks.create.mock.calls[0][0].data.jobPayload)).toMatchObject(legacy);
    expect(mocks.resolveImageProvider).toHaveBeenCalledWith(request.provider, request.model, { hasSourceImage: true, hasMask: false, hasStrength: true }, 'user-1', 'server');
    expect(mocks.resolveGenerationSeed).toHaveBeenCalledWith(123);
    expect(mocks.presetFind).toHaveBeenCalled();
  });

  it.each(['5:4', '', null, 1, true, ['1:1'], { ratio: '1:1' }])('rejects invalid aspectRatio %j in HTTP and service submissions', async aspectRatio => {
    expect((await dispatchGenerate({ ...request, aspectRatio })).status).toBe(400);
    await expect(generateImage({ ...request, aspectRatio } as GenerateImageRequest, '', 'user-1')).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each(['', '0:1', '1:0', '-1:1', '1.5:1', '1e2:100', '1:4', '4:1', '1001:1000', '1000:1001', '00001:1', '21 :9', '21:9\n', null, 1, true, ['21:9'], { ratio: '21:9' }])('rejects invalid customAspectRatio %j at HTTP and service boundaries before quota', async customAspectRatio => {
    expect((await dispatchGenerate({ ...request, customAspectRatio })).status).toBe(400);
    await expect(generateImage({ ...request, customAspectRatio } as GenerateImageRequest, '', 'user-1')).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.resolveImageProvider).not.toHaveBeenCalled();
    expect(mocks.reserveGenerationSlot).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it('rejects conflicting fixed and custom ratios before quota reservation', async () => {
    const conflict = { ...request, aspectRatio: '16:9' as const, customAspectRatio: '21:9' };
    expect((await dispatchGenerate(conflict)).status).toBe(400);
    await expect(generateImage(conflict, '', 'user-1')).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.resolveImageProvider).not.toHaveBeenCalled();
    expect(mocks.reserveGenerationSlot).not.toHaveBeenCalled();
  });

  it('snapshots a custom ratio and user quality while ignoring obsolete client dimensions', async () => {
    mocks.presetFind.mockResolvedValue({ value: JSON.stringify(configuredPreset) });
    const response = await dispatchGenerate({ ...request, customAspectRatio: '21:9', width: {}, height: -1, quality: 'low', strength: 'invalid', seed: -42, sourceImage: 'data:image/png;base64,YQ==' });
    expect(response.status).toBe(200);
    const data = mocks.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ width: 2352, height: 1008, quality: 'low' });
    const payload = JSON.parse(data.jobPayload);
    expect(payload).toMatchObject({
      width: 2352,
      height: 1008,
      aspectRatio: '21:9',
      requestedWidth: 2352,
      requestedHeight: 1008,
      quality: 'low',
      strength: 0.65,
      seed: 4242,
    });
    expect(payload).not.toHaveProperty('customAspectRatio');
    expect(mocks.resolveGenerationSeed).toHaveBeenCalledWith(undefined);
  });

  it('uses model preset defaults over HTTP when aspectRatio, width, and height are all omitted', async () => {
    mocks.presetFind.mockResolvedValue({ value: JSON.stringify(configuredPreset) });
    const { width: _width, height: _height, quality: _quality, ...minimalBody } = request;
    const response = await dispatchGenerate(minimalBody);
    expect(response.status).toBe(200);
    const payload = JSON.parse(mocks.create.mock.calls[0][0].data.jobPayload);
    expect(payload).toMatchObject({
      width: 2048,
      height: 1152,
      aspectRatio: '16:9',
      requestedWidth: 2048,
      requestedHeight: 1152,
      quality: 'high',
    });
  });

  it('accepts valid 1k/2k/4k IMAGE_SCALE_SIZES pixel requests through HTTP ALLOWED_SIZES validation', async () => {
    mocks.presetFind.mockResolvedValue({
      value: JSON.stringify({
        'demo-image-1': {
          sizes: { '3:4': { width: 1536, height: 2048 }, '1:1': { width: 2880, height: 2880 } },
          resolution: '2k',
          resolutions: ['1k', '2k', '4k'],
          quality: 'high',
        },
      }),
    });
    const res2k = await dispatchGenerate({ ...request, width: 1536, height: 2048, quality: 'high' });
    expect(res2k.status).toBe(200);
    expect(JSON.parse(mocks.create.mock.calls[0][0].data.jobPayload)).toMatchObject({
      width: 1536,
      height: 2048,
      requestedWidth: 1536,
      requestedHeight: 2048,
    });

    const res4k = await dispatchGenerate({ ...request, width: 2880, height: 2880, quality: 'high' });
    expect(res4k.status).toBe(200);
    expect(JSON.parse(mocks.create.mock.calls[1][0].data.jobPayload)).toMatchObject({
      width: 2880,
      height: 2880,
      requestedWidth: 2880,
      requestedHeight: 2880,
    });
  });

  it('accepts a custom ratio without legacy dimensions and retains fallback tuning', async () => {
    const { width: _width, height: _height, quality: _quality, ...ratioRequest } = request;
    expect((await dispatchGenerate({ ...ratioRequest, customAspectRatio: '21:9' })).status).toBe(200);
    expect(JSON.parse(mocks.create.mock.calls[0][0].data.jobPayload)).toMatchObject({ width: 1568, height: 672, quality: 'medium', seed: 4242 });
  });

  it('ignores obsolete pixel inputs after the administrator has enabled the explicit quality', async () => {
    mocks.presetFind.mockResolvedValue({ value: JSON.stringify({ 'demo-image-1': { sizes: { '9:16': { width: 1024, height: 1792 } }, quality: 'low', qualities: ['low'] } }) });
    const response = await dispatchGenerate({ ...request, aspectRatio: '9:16', width: {}, height: -1, quality: 'low', strength: 'invalid', seed: -42 });
    expect(response.status).toBe(200);
    const payload = JSON.parse(mocks.create.mock.calls[0][0].data.jobPayload);
    expect(payload).toMatchObject({ width: 1024, height: 1792, quality: 'low', seed: 4242 });
    expect(payload).not.toHaveProperty('strength');
  });

  it.each([
    { aspectRatio: '1:1', resolution: '4k' },
    { aspectRatio: '1:1', quality: 'high' },
    { width: 2880, height: 2880 },
  ])('rejects output parameters outside the administrator options before quota reservation: %j', async choice => {
    mocks.presetFind.mockResolvedValue({ value: JSON.stringify({ 'demo-image-1': { sizes: { '1:1': { width: 1024, height: 1024 } }, resolution: '1k', quality: 'medium', resolutions: ['1k', '2k'], qualities: ['medium'] } }) });
    await expect(generateImage({ ...request, quality: undefined, ...choice } as GenerateImageRequest, '', 'user-1')).rejects.toMatchObject({ statusCode: 400 });
    expect(mocks.reserveGenerationSlot).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
  it('uses administrator defaults when internal callers omit output parameters', async () => {
    mocks.presetFind.mockResolvedValue({ value: JSON.stringify({ 'demo-image-1': { sizes: { '16:9': { width: 2048, height: 1152 } }, resolution: '2k', quality: 'high', applyQuality: true } }) });
    await generateImage({ ...request, width: undefined, height: undefined, quality: undefined }, '', 'user-1');
    expect(JSON.parse(mocks.create.mock.calls[0][0].data.jobPayload)).toMatchObject({ width: 2048, height: 1152, quality: 'high', resolution: '2k', qualityOverride: true });
  });

  it('retains legacy HTTP size validation when aspectRatio is omitted', async () => {
    expect((await dispatchGenerate({ ...request, width: 1234 })).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([
    [{ isActive: false, canUseWorkspace: true, canUseProductSuite: true }, '账户已停用'],
    [{ isActive: true, canUseWorkspace: false, canUseProductSuite: false }, '当前账户没有此生成操作的使用权限'],
  ])('rejects unauthorized accounts through real quota admission before task creation: %j', async (account, message) => {
    const actual = await vi.importActual<typeof ActualGenerationQuota>('../src/services/generationQuota');
    mocks.reserveGenerationSlot.mockImplementation(actual.reserveGenerationSlot);
    mocks.transaction.mockImplementation(async action => action({
      user: { findUnique: async () => ({ dailyGenerationQuota: 20, ...account }) },
      siteConfig: { findMany: async () => [] },
      generatedImage: { create: mocks.create },
    }));
    await expect(generateImage(request, '127.0.0.1', 'user-1')).rejects.toMatchObject({ statusCode: 403, message });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it('refunds the quota reservation and reports 503 when the queue is unavailable', async () => {
    mocks.enqueue.mockRejectedValue(new Error('Redis connection refused'));
    mocks.findUnique.mockResolvedValue({
      status: 'pending',
      userId: 'user-1',
      createdAt: new Date('2026-09-18T09:00:00Z'),
      provider: 'custom-demo-provider',
    });
    mocks.updateMany.mockResolvedValue({ count: 1 });

    await expect(generateImage(request, '127.0.0.1', 'user-1')).rejects.toMatchObject({ statusCode: 503 });

    expect(mocks.releaseGenerationSlot).toHaveBeenCalledWith(expect.anything(), 'user-1', expect.any(Date));
    expect(mocks.recordGenerationFailure).toHaveBeenCalledWith(expect.anything(), '2026-09-18', 'custom-demo-provider');
  });

  it('propagates a quota rejection without enqueueing anything', async () => {
    mocks.reserveGenerationSlot.mockRejectedValue(new HttpError(429, '全站今日生成额度（50 次）已用完，请明天再试或联系管理员'));

    await expect(generateImage(request, '127.0.0.1', 'user-1')).rejects.toMatchObject({ statusCode: 429 });

    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it('rejects before quota reservation when no live generation worker is available', async () => {
    mocks.assertAvailable.mockRejectedValue(new HttpError(503, 'Generation worker is unavailable'));
    await expect(generateImage(request, '127.0.0.1', 'user-1')).rejects.toMatchObject({ statusCode: 503 });
    expect(mocks.reserveGenerationSlot).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('retries a quota P2002 even when the request has an idempotency key', async () => {
    mocks.reserveGenerationSlot.mockRejectedValueOnce({ code: 'P2002', meta: { modelName: 'DailyGenerationQuota', target: ['date'] } });
    const result = await generateImage({ ...request, idempotencyKey: 'quota-race' }, '127.0.0.1', 'user-1');
    expect(result.pending).toBe(true);
    expect(mocks.reserveGenerationSlot).toHaveBeenCalledTimes(2);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it('does not retry or disguise an unrelated unique constraint violation', async () => {
    const error = { code: 'P2002', meta: { modelName: 'GeneratedImage', target: ['id'] } };
    mocks.create.mockRejectedValue(error);
    await expect(generateImage({ ...request, idempotencyKey: 'other-race' }, '127.0.0.1', 'user-1')).rejects.toBe(error);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.findFirst).toHaveBeenCalledTimes(2);
    expect(mocks.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { userId: 'user-1', idempotencyKey: 'other-race' } }));
  });
  it('returns the winning task only for the actual idempotency constraint', async () => {
    mocks.create.mockRejectedValue({ code: 'P2002', meta: { modelName: 'GeneratedImage', target: ['userId', 'idempotencyKey'] } });
    mocks.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'winner', status: 'pending', duration: 0, requestHash: fixtureRequestHash() });
    expect(await generateImage({ ...request, idempotencyKey: 'same-key' }, '127.0.0.1', 'user-1'))
      .toMatchObject({ id: 'winner', pending: true });
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it('releases idempotencyKey on enqueue 503 failure so an immediate retry is not poisoned', async () => {
    mocks.enqueue.mockRejectedValueOnce(new Error('Redis timeout'));
    mocks.findUnique.mockResolvedValueOnce({
      status: 'pending',
      userId: 'user-1',
      createdAt: new Date('2026-09-18T09:00:00Z'),
      provider: 'custom-demo-provider',
      attempts: 0,
      diagnostics: '{}',
      jobPayload: '{}',
      imageChatTurn: null,
    });
    mocks.updateMany.mockResolvedValueOnce({ count: 1 });

    await expect(generateImage({ ...request, idempotencyKey: 'retry-after-503' }, '127.0.0.1', 'user-1'))
      .rejects.toMatchObject({ statusCode: 503 });
    expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'failed', idempotencyKey: null }),
    }));
  });

  it('includes status=failed when an idempotent lookup hits a failed task', async () => {
    mocks.findFirst.mockResolvedValueOnce({
      id: 'failed-task',
      requestHash: fixtureRequestHash(),
      status: 'failed',
      imageUrl: '',
      isPublic: true,
      accessToken: '',
      duration: 0,
    });

    const result = await generateImage({ ...request, idempotencyKey: 'dead-key' }, '127.0.0.1', 'user-1');
    expect(result).toMatchObject({ id: 'failed-task', pending: false, status: 'failed', imageUrl: '' });
  });

  it('validates and persists GIF outputFormat, frameCount, frameDurationMs, and ChatGPT2API Studio sizes on POST /api/generate', async () => {
    // Rejects frameCount when outputFormat is not gif
    const nonGifFrames = await dispatchGenerate({ ...request, outputFormat: 'png', frameCount: 12 });
    expect(nonGifFrames.status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();

    // Rejects outputFormat: 'gif' on non-gpt-image-2.6 model before quota reservation
    const nonGifModel = await dispatchGenerate({ ...request, outputFormat: 'gif', frameCount: 12 });
    expect(nonGifModel.status).toBe(400);
    expect(mocks.reserveGenerationSlot).not.toHaveBeenCalled();

    const gif = {
      ...request,
      model: 'gpt-image-2.6',
      quality: 'auto',
      outputFormat: 'gif',
      frameCount: 16,
      frameDurationMs: 120,
    };
    mocks.resolveImageProvider.mockResolvedValue({ ...resolvedProvider, model: gif.model });
    const submit = (width: number, height: number) => {
      mocks.presetFind.mockResolvedValue({
        value: JSON.stringify({
          [gif.model]: {
            sizes: { '3:4': { width, height } },
            quality: 'auto',
            qualities: ['auto', 'low', 'medium', 'high'],
          },
        }),
      });
      return dispatchGenerate({ ...gif, width, height });
    };

    // The request parser accepts this legacy size, but GPT Image 2 requires multiples of 16.
    const invalidGif = await submit(1024, 1365);
    expect(invalidGif.status).toBe(400);
    expect(mocks.reserveGenerationSlot).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();

    const okGif = await submit(768, 1024);
    expect(okGif.status).toBe(200);
    const savedPayload = JSON.parse(mocks.create.mock.calls[0][0].data.jobPayload);
    expect(savedPayload).toMatchObject({
      model: 'gpt-image-2.6',
      width: 768,
      height: 1024,
      quality: 'auto',
      outputFormat: 'gif',
      frameCount: 16,
      frameDurationMs: 120,
    });
  });
});
