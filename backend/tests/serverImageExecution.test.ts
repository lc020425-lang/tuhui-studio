import type * as ActualImageStorage from '../src/services/imageStorage';
import type * as ActualModelRouting from '../src/services/modelRouting';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const provider = 'custom-8813191f-f131-4f8d-980c-3df6042d48b4';
const mocks = vi.hoisted(() => ({
  configFind: vi.fn(), siteConfigFind: vi.fn(), imageFind: vi.fn(), imageUpdateMany: vi.fn(), transaction: vi.fn(),
  userFind: vi.fn(), sharedKey: vi.fn(), logicalCandidates: vi.fn(), save: vi.fn(), study: vi.fn(async () => null as string | null), remove: vi.fn(async () => ({ failedPaths: [] as string[] })),
}));
vi.mock('../src/utils/prisma', () => ({ prisma: {
  apiConfig: { findUnique: mocks.configFind },
  siteConfig: { findUnique: mocks.siteConfigFind },
  user: { findUnique: mocks.userFind },
  generatedImage: { findUnique: mocks.imageFind, updateMany: mocks.imageUpdateMany },
  $transaction: mocks.transaction,
} }));
vi.mock('../src/utils/apiKeyCrypto', () => ({ decryptApiKey: mocks.sharedKey, decryptProxyUrl: () => '' }));
vi.mock('../src/services/modelRouting', async original => ({
  ...await original<typeof ActualModelRouting>(),
  resolveLogicalCandidates: mocks.logicalCandidates,
}));
vi.mock('../src/services/imageStorage', async original => ({
  ...await original<typeof ActualImageStorage>(),
  getUploadDirectory: () => './uploads', getImageStorage: () => ({ save: mocks.save, saveStudyReference: mocks.study, remove: mocks.remove }),
}));
vi.mock('../src/services/usageStats', () => ({ recordGenerationSuccess: vi.fn() }));
vi.mock('../src/utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { resolveGenerationSeed, resolveImageProvider, resolveLogicalImageRoute, runGenerationAttempt, taskRequestFromRecord } from '../src/services/generationRunner';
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
  mocks.siteConfigFind.mockResolvedValue(null);
  mocks.configFind.mockResolvedValue({
    provider, isActive: true, apiProtocol: 'openai-images', apiKey: 'encrypted', proxyUrl: null,
    baseUrl: 'https://images.example/v1', models: '["gpt-image-2"]',
    capabilities: JSON.stringify({ 'gpt-image-2': { textToImage: true, imageToImage: true } }),
  });
  mocks.sharedKey.mockReturnValue('platform-key');
  mocks.userFind.mockResolvedValue({ imageExecution: 'browser', imageApiKeys: JSON.stringify({ [provider]: 'legacy-owner-key' }) });
  mocks.logicalCandidates.mockResolvedValue([]);
  mocks.imageFind.mockImplementation(async ({ select }: { select: Record<string, boolean> }) => (
    select.imageUrl ? { imageUrl: '', thumbnailUrl: '' } : select.provider ? { ...task } : { status: 'running' }
  ));
  mocks.imageUpdateMany.mockResolvedValue({ count: 1 });
  mocks.transaction.mockImplementation(async action => action({ generatedImage: { updateMany: mocks.imageUpdateMany } }));
  mocks.save.mockResolvedValue({ imageUrl: '/uploads/task-1.png', thumbnailUrl: '/uploads/thumbnails/task-1.webp' });
});
afterEach(() => vi.unstubAllGlobals());

describe('统一平台密钥的服务器生图执行', () => {
  it.each(['auto', 'server'] as const)('%s 执行只解析平台密钥，旧个人密钥不能覆盖', async execution => {
    const resolved = await resolveImageProvider(provider, 'gpt-image-2', textToImage, 'owner-1', execution);
    expect(resolved).toMatchObject({ apiKey: 'platform-key' });
    expect(resolved).not.toHaveProperty('browserDirect');
    expect(mocks.sharedKey).toHaveBeenCalledWith('encrypted', provider);
    expect(mocks.userFind).not.toHaveBeenCalled();
  });

  it.each(['{invalid-json', '[]', 'null', JSON.stringify({ [provider]: 'unreadable-legacy-encrypted-key' })])('历史用户密钥数据损坏也不影响平台通道：%s', async imageApiKeys => {
    mocks.userFind.mockResolvedValue({ imageApiKeys });
    expect(await resolveImageProvider(provider, 'gpt-image-2', textToImage, 'owner-1'))
      .toMatchObject({ apiKey: 'platform-key' });
    expect(mocks.userFind).not.toHaveBeenCalled();
  });

  it('用户记录不可读时仍可使用平台密钥', async () => {
    mocks.userFind.mockRejectedValue(new Error('个人密钥读取不得发生'));
    expect(await resolveImageProvider(provider, 'gpt-image-2', textToImage, 'owner-1'))
      .toMatchObject({ apiKey: 'platform-key' });
    expect(mocks.userFind).not.toHaveBeenCalled();
  });

  it('平台通道没有密钥时直接失败，不回退到旧个人密钥', async () => {
    mocks.sharedKey.mockReturnValue('');
    await expect(resolveImageProvider(provider, 'gpt-image-2', textToImage, 'owner-1')).rejects.toMatchObject({
      statusCode: 400, message: expect.stringContaining('管理员在模型通道中配置平台 Key'),
    });
    expect(mocks.userFind).not.toHaveBeenCalled();
  });
});

describe('逻辑路由继续使用各通道的平台密钥', () => {
  const secondProvider = 'custom-7fc458c8-b1d6-4487-a24b-290c3e326210';
  const candidate = (providerName: string, priority: number) => ({
    provider: providerName, upstreamModel: 'gpt-image-2', priority, apiProtocol: 'openai-images',
    flags: { textToImage: true, imageToImage: true, strength: false },
  });

  it('优先通道缺少平台密钥时继续下一通道，不读取任何个人密钥', async () => {
    const config = await mocks.configFind();
    mocks.configFind.mockImplementation(async ({ where }) => ({ ...config, provider: where.provider, apiKey: where.provider === provider ? '' : 'second-encrypted' }));
    mocks.sharedKey.mockImplementation(value => value === 'second-encrypted' ? 'second-platform-key' : '');
    mocks.logicalCandidates.mockResolvedValue([candidate(provider, 1), candidate(secondProvider, 2)]);
    const resolved = await resolveLogicalImageRoute('gpt-image-2', textToImage, 'owner-1');
    expect(resolved).toMatchObject({ providerName: secondProvider, apiKey: 'second-platform-key', logicalModel: 'gpt-image-2', fallbackRoutes: 0 });
    expect(mocks.configFind.mock.calls.slice(-2).map(([args]) => args.where.provider)).toEqual([provider, secondProvider]);
    expect(mocks.userFind).not.toHaveBeenCalled();
  });

  it('所有通道缺少平台密钥时失败，不以旧个人密钥绕过配置检查', async () => {
    mocks.sharedKey.mockReturnValue('');
    mocks.logicalCandidates.mockResolvedValue([candidate(provider, 1), candidate(secondProvider, 2)]);
    await expect(resolveLogicalImageRoute('gpt-image-2', textToImage, 'owner-1')).rejects.toMatchObject({
      statusCode: 400, message: expect.stringContaining('所有渠道均不可用'),
    });
    expect(mocks.userFind).not.toHaveBeenCalled();
  });
});

describe('服务器使用平台密钥执行任务', () => {
  it('平台密钥缺失时不调用上游、不领取执行任务，也不读取个人密钥', async () => {
    mocks.sharedKey.mockReturnValue('');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(runGenerationAttempt({ generationId: 'task-1', schemaVersion: 1 })).rejects.toMatchObject({ statusCode: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.imageUpdateMany).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.userFind).not.toHaveBeenCalled();
  });

  it('keeps the master option on worker replay without sending it to the provider', async () => {
    const jobPayload = JSON.stringify({ ...JSON.parse(task.jobPayload), keepMaster: true });
    mocks.imageFind.mockImplementation(async ({ select }) => select.provider ? { ...task, jobPayload } : { status: 'running' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: 'aW1n' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })));
    await runGenerationAttempt({ generationId: 'task-1', schemaVersion: 1 });
    expect(mocks.save.mock.calls[0][2]).toMatchObject({ keepMaster: true, width: 1024, height: 1024 });
    expect(String(vi.mocked(fetch).mock.calls[0][1]?.body)).not.toContain('keepMaster');
  });

  it('使用平台密钥调用上游，记录完成时间并清除任务负载', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: 'aW1n' }] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })));
    await runGenerationAttempt({ generationId: 'task-1', schemaVersion: 1 });
    const headers = vi.mocked(fetch).mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer platform-key');
    expect(mocks.userFind).not.toHaveBeenCalled();
    const completion = mocks.imageUpdateMany.mock.calls.find(([update]) => update.data.status === 'completed')?.[0];
    expect(completion.data).toMatchObject({ completedAt: expect.any(Date) });
    // The replayable payload is dropped; only the non-replayable learning record survives.
    const persisted = JSON.parse(completion.data.jobPayload);
    expect(persisted).toMatchObject({ study: { prompt: 'A cup', model: 'gpt-image-2', mode: 'txt2img', referenceRetained: false } });
    expect(persisted).not.toHaveProperty('sourceImage');
    expect(persisted).not.toHaveProperty('width');
  });

  it.each([false, true])('任务重放保留 GPT 原生参数并沿用首次受理的 seed（改图：%s）', async editing => {
    const seed = resolveGenerationSeed();
    const payload = {
      ...JSON.parse(task.jobPayload),
      background: 'transparent',
      inputFidelity: 'high',
      moderation: 'low',
      seed,
      outputFormat: 'webp',
      outputCompression: 0,
      responseFormat: 'b64_json',
      ...(editing ? { sourceImage: 'data:image/png;base64,c291cmNl' } : {}),
    };
    const jobPayload = JSON.stringify(payload);
    const storedTask = { ...task, jobPayload };
    const replayed = taskRequestFromRecord(storedTask);
    expect(replayed).toMatchObject({
      background: 'transparent',
      inputFidelity: 'high',
      moderation: 'low',
      seed,
      outputFormat: 'webp',
      outputCompression: 0,
      responseFormat: 'b64_json',
    });
    expect(storedTask.jobPayload).toBe(jobPayload);

    let attempts = 0;
    mocks.imageFind.mockImplementation(async ({ select }) => select.provider
      ? { ...storedTask, attempts: attempts++ }
      : { status: 'running' });
    let requests = 0;
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => {
      requests += 1;
      return requests === 1
        ? new Response(JSON.stringify({ error: 'retryable connection rejection' }), { status: 429, headers: { 'content-type': 'application/json' } })
        : new Response(JSON.stringify({ data: [{ b64_json: 'aW1n' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    vi.useFakeTimers();
    try {
      const firstAttempt = runGenerationAttempt({ generationId: task.id, schemaVersion: 1 });
      await vi.runAllTimersAsync();
      await firstAttempt;
      // 再次从同一持久负载重放，模拟 worker 重试或重启，不再次生成 seed。
      await runGenerationAttempt({ generationId: task.id, schemaVersion: 1 });
    } finally {
      vi.useRealTimers();
    }

    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(3);
    for (const [url, init] of vi.mocked(fetch).mock.calls) {
      expect(String(url)).toContain(editing ? '/images/edits' : '/images/generations');
      const body = editing ? Object.fromEntries((init?.body as FormData).entries()) : JSON.parse(String(init?.body));
      expect(body.seed).toBe(editing ? String(seed) : seed);
      expect(body).toMatchObject(editing
        ? { background: 'transparent', input_fidelity: 'high', moderation: 'low', output_format: 'webp', output_compression: '0', response_format: 'b64_json' }
        : { background: 'transparent', moderation: 'low', output_format: 'webp', output_compression: 0, response_format: 'b64_json' });
      if (!editing) expect(body).not.toHaveProperty('input_fidelity');
      expect((init?.headers as Record<string, string>)['Idempotency-Key']).toBe(task.id);
    }
    expect(storedTask.jobPayload).toBe(jobPayload);
    expect(JSON.parse(storedTask.jobPayload).background).toBe('transparent');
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
    expect(mocks.save.mock.calls[0][2]).toMatchObject({ preserveOriginal: true });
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

  it('enforces exact target 768x1024 via borderless cover for an upstream horizontal 1774x887 img2img result through runGenerationAttempt', async () => {
    const { mkdtemp, readFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const actualStorage = await vi.importActual<typeof ActualImageStorage>('../src/services/imageStorage');
    const root = await mkdtemp(path.join(tmpdir(), 'worker-e2e-cover-1774x887-'));
    try {
      const realStorage = new actualStorage.LocalImageStorage(root);
      mocks.save.mockImplementation((id, res, opts) => realStorage.save(id, res, opts));

      const sourceRef = await sharp({ create: { width: 800, height: 400, channels: 3, background: '#f1f5f9' } }).png().toBuffer();
      const upstreamSvg = [
        '<svg xmlns="http://www.w3.org/2000/svg" width="1774" height="887" viewBox="0 0 1774 887">',
        '<rect width="1774" height="887" fill="#e2e8f0"/>',
        '<circle cx="887" cy="443.5" r="220" fill="#dc1428"/>',
        '</svg>',
      ].join('');
      const upstreamLandscape = await sharp(Buffer.from(upstreamSvg)).png().toBuffer();
      const portraitPayload = {
        ...JSON.parse(task.jobPayload),
        width: 768,
        height: 1024,
        aspectRatio: '3:4',
        requestedWidth: 768,
        requestedHeight: 1024,
        sourceImage: `data:image/png;base64,${sourceRef.toString('base64')}`,
      };
      const portraitTask = { ...task, width: 768, height: 1024, storageDir: root, jobPayload: JSON.stringify(portraitPayload) };
      mocks.imageFind.mockImplementation(async ({ select }) => (
        select.imageUrl ? { imageUrl: '', thumbnailUrl: '' } : select.provider ? portraitTask : { status: 'running' }
      ));
      vi.stubGlobal('fetch', vi.fn(async () => new Response(
        JSON.stringify({ data: [{ b64_json: upstreamLandscape.toString('base64') }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )));

      await runGenerationAttempt({ generationId: task.id, schemaVersion: 1 });
      const completion = mocks.imageUpdateMany.mock.calls.find(([update]) => update.data.status === 'completed')?.[0];
      expect(completion?.data.imageUrl).toMatch(/^\/uploads\/task-1-.*\.png$/);
      expect(completion?.data).toMatchObject({ width: 768, height: 1024 });
      expect(JSON.parse(completion.data.diagnostics)).toMatchObject({
        requested_width: 768,
        requested_height: 1024,
        requested_aspect_ratio: '3:4',
        original_width: 1774,
        original_height: 887,
        output_width: 768,
        output_height: 1024,
        upscaled: true,
        cropped: true,
        padded: false,
      });

      const savedFile = path.join(root, path.basename(completion.data.imageUrl));
      const savedBytes = await readFile(savedFile);
      const { data, info } = await sharp(savedBytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      expect([info.width, info.height]).toEqual([768, 1024]);

      let minX = info.width; let maxX = -1; let minY = info.height; let maxY = -1;
      let whiteEdgePixels = 0;
      for (let y = 0; y < info.height; y++) {
        for (let x = 0; x < info.width; x++) {
          const i = (y * info.width + x) * 4;
          if ((x === 0 || x === info.width - 1 || y === 0 || y === info.height - 1)
            && data[i] >= 252 && data[i + 1] >= 252 && data[i + 2] >= 252) {
            whiteEdgePixels += 1;
          }
          if (data[i] > 180 && data[i + 1] < 70 && data[i + 2] < 70) {
            minX = Math.min(minX, x); maxX = Math.max(maxX, x);
            minY = Math.min(minY, y); maxY = Math.max(maxY, y);
          }
        }
      }
      expect(whiteEdgePixels).toBe(0);
      const circleW = maxX - minX + 1;
      const circleH = maxY - minY + 1;
      expect(Math.abs(circleW - circleH) / Math.max(circleW, circleH)).toBeLessThan(0.02);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('center-crops and upscales a portrait 1024x1120 gpt-image-2 output for 2048x2048 target to exact 2048x2048 with zero white borders and surfaces diagnostics', async () => {
    const { mkdtemp, readFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const actualStorage = await vi.importActual<typeof ActualImageStorage>('../src/services/imageStorage');
    const root = await mkdtemp(path.join(tmpdir(), 'worker-e2e-gpt-portrait-2048-'));
    try {
      const realStorage = new actualStorage.LocalImageStorage(root);
      mocks.save.mockImplementation((id, res, opts) => realStorage.save(id, res, opts));

      const upstreamPoster = await sharp({
        create: { width: 1024, height: 1120, channels: 3, background: { r: 42, g: 24, b: 18 } },
      }).png().toBuffer();
      const square2kPayload = {
        ...JSON.parse(task.jobPayload),
        width: 2048,
        height: 2048,
        aspectRatio: '1:1',
        requestedWidth: 2048,
        requestedHeight: 2048,
      };
      const square2kTask = { ...task, width: 2048, height: 2048, storageDir: root, jobPayload: JSON.stringify(square2kPayload) };
      mocks.imageFind.mockImplementation(async ({ select }) => (
        select.imageUrl ? { imageUrl: '', thumbnailUrl: '' } : select.provider ? square2kTask : { status: 'running' }
      ));
      vi.stubGlobal('fetch', vi.fn(async () => new Response(
        JSON.stringify({ data: [{ b64_json: upstreamPoster.toString('base64') }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )));

      await runGenerationAttempt({ generationId: task.id, schemaVersion: 1 });
      const completion = mocks.imageUpdateMany.mock.calls.find(([update]) => update.data.status === 'completed')?.[0];
      expect(completion?.data).toMatchObject({ width: 2048, height: 2048 });
      expect(JSON.parse(completion.data.diagnostics)).toMatchObject({
        requested_width: 2048,
        requested_height: 2048,
        requested_aspect_ratio: '1:1',
        original_width: 1024,
        original_height: 1120,
        output_width: 2048,
        output_height: 2048,
        upscaled: true,
        cropped: true,
        padded: false,
        output_format: 'png',
      });

      const savedBytes = await readFile(path.join(root, path.basename(completion.data.imageUrl)));
      const { data, info } = await sharp(savedBytes).raw().toBuffer({ resolveWithObject: true });
      expect([info.width, info.height]).toEqual([2048, 2048]);
      // Left and right edge columns remain dark poster color, never solid white padding
      for (const x of [0, info.width - 1]) {
        const idx = (Math.floor(info.height / 2) * info.width + x) * info.channels;
        expect(data[idx]).toBeLessThan(80);
        expect(data[idx + 1]).toBeLessThan(80);
        expect(data[idx + 2]).toBeLessThan(80);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('crops mismatched 936x1024 to inscribed 936x936 without enlarging or white padding when image_upscale_enabled is false', async () => {
    const { mkdtemp, readFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const actualStorage = await vi.importActual<typeof ActualImageStorage>('../src/services/imageStorage');
    const root = await mkdtemp(path.join(tmpdir(), 'worker-e2e-upscale-disabled-'));
    try {
      mocks.siteConfigFind.mockResolvedValue({ value: 'false' });
      const realStorage = new actualStorage.LocalImageStorage(root);
      mocks.save.mockImplementation((id, res, opts) => realStorage.save(id, res, opts));

      const upstreamPoster = await sharp({
        create: { width: 936, height: 1024, channels: 3, background: { r: 30, g: 50, b: 70 } },
      }).png().toBuffer();
      const square2kPayload = {
        ...JSON.parse(task.jobPayload),
        width: 2048,
        height: 2048,
        aspectRatio: '1:1',
        requestedWidth: 2048,
        requestedHeight: 2048,
      };
      const square2kTask = { ...task, width: 2048, height: 2048, storageDir: root, jobPayload: JSON.stringify(square2kPayload) };
      mocks.imageFind.mockImplementation(async ({ select }) => (
        select.imageUrl ? { imageUrl: '', thumbnailUrl: '' } : select.provider ? square2kTask : { status: 'running' }
      ));
      vi.stubGlobal('fetch', vi.fn(async () => new Response(
        JSON.stringify({ data: [{ b64_json: upstreamPoster.toString('base64') }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )));

      await runGenerationAttempt({ generationId: task.id, schemaVersion: 1 });
      const completion = mocks.imageUpdateMany.mock.calls.find(([update]) => update.data.status === 'completed')?.[0];
      expect(completion?.data).toMatchObject({ width: 936, height: 936 });
      expect(JSON.parse(completion.data.diagnostics)).toMatchObject({
        requested_width: 2048,
        requested_height: 2048,
        requested_aspect_ratio: '1:1',
        original_width: 936,
        original_height: 1024,
        output_width: 936,
        output_height: 936,
        upscaled: false,
        cropped: true,
        padded: false,
      });

      const savedBytes = await readFile(path.join(root, path.basename(completion.data.imageUrl)));
      const savedMeta = await sharp(savedBytes).metadata();
      expect([savedMeta.width, savedMeta.height]).toEqual([936, 936]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
