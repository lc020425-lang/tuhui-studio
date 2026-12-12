import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { classifyImageFailure } from '../src/services/imageFailurePolicy';
import { alignMaskBufferToSource, postProcessGeneratedImage } from '../src/services/imagePostProcessor';
import { getStoredImageMetadata, LocalImageStorage } from '../src/services/imageStorage';
import { isFailoverEligible } from '../src/services/modelRouting';
import { cleanPromptDisplayText, PromptLibraryService } from '../src/services/promptLibrary';
import { BUILTIN_PROMPT_LIBRARY_ITEMS } from '../src/services/builtinPromptCatalog';
import { CustomOpenAICompatibleProvider } from '../src/services/aiProviders/customOpenAICompatible';
import { ProviderGenerationError } from '../src/services/aiProviders/types';
import { buildModelCatalogView } from '../src/modules/catalog/catalog.view';
import { RealtimeMonitorService } from '../src/modules/monitor/monitor.service';

const retention = require('../../maintenance/image-retention.cjs') as {
  runRetention: (options: {apply:boolean}, service: {previewMediaCleanup:(scope:string)=>unknown;executeMediaCleanup:(options:{scope:string;trigger:string})=>unknown}) => Promise<unknown>;
};

describe('chatgpt2api-inspired backend optimizations', () => {
  it('classifies upstream failures into safe public messages and preserves raw diagnostics', () => {
    const policyViolation = classifyImageFailure(
      new ProviderGenerationError('{"error":{"code":"content_policy_violation","message":"Blocked by safety system"}}', {
        status_code: 400,
      }),
    );
    expect(policyViolation.code).toBe('content_policy_violation');
    expect(policyViolation.retryable).toBe(false);
    expect(policyViolation.publicMessage).toContain('内容安全策略');
    expect(policyViolation.diagnostics.raw_error).toContain('content_policy_violation');

    const rateLimit = classifyImageFailure(
      new ProviderGenerationError('429 Too Many Requests: sk-secret1234567890abcdef', {
        status_code: 429,
      }),
    );
    expect(rateLimit.code).toBe('upstream_rate_limit');
    expect(rateLimit.retryable).toBe(true);
    expect(rateLimit.rawMessage).toContain('sk-[REDACTED]');
  });

  it('flattens alpha to white for JPEG conversion and upscales smaller images with Lanczos3 when requested', async () => {
    const srcPng = await sharp({
      create: {
        width: 64,
        height: 64,
        channels: 4,
        background: { r: 255, g: 0, b: 0, alpha: 0 },
      },
    })
      .png()
      .toBuffer();

    const converted = await postProcessGeneratedImage(srcPng, 'image/png', {
      targetWidth: 128,
      targetHeight: 128,
      outputFormat: 'jpeg',
      outputCompression: 85,
      upscaleIfSmaller: true,
    });

    expect(converted.mimeType).toBe('image/jpeg');
    expect(converted.extension).toBe('jpg');
    expect(converted.upscaled).toBe(true);
    expect(converted.formatConverted).toBe(true);
    expect([converted.outputWidth, converted.outputHeight]).toEqual([128, 128]);

    const rawPixels = await sharp(converted.buffer).raw().toBuffer();
    // Transparent pixels flattened onto white (#ffffff) should be near 255
    expect(rawPixels[0]).toBeGreaterThan(245);
    expect(rawPixels[1]).toBeGreaterThan(245);
    expect(rawPixels[2]).toBeGreaterThan(245);
  });

  it('aligns mismatched mask dimensions to match the EXIF-oriented source image', async () => {
    const source = await sharp({ create: { width: 120, height: 80, channels: 4, background: '#336699' } }).png().toBuffer();
    const mask = await sharp({ create: { width: 60, height: 40, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } }).png().toBuffer();
    const aligned = await alignMaskBufferToSource(source, mask);
    const meta = await sharp(aligned).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([120, 80, 'png']);

    // EXIF orientation 6 swaps raw 120x80 JPEG into visual 80x120
    const exifSource = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#336699' } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const alignedExif = await alignMaskBufferToSource(exifSource, mask);
    const exifMeta = await sharp(alignedExif).metadata();
    expect([exifMeta.width, exifMeta.height, exifMeta.format]).toEqual([80, 120, 'png']);

    const alreadyOrientedMask = await sharp({ create: { width: 80, height: 120, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } }).png().toBuffer();
    const unchanged = await alignMaskBufferToSource(exifSource, alreadyOrientedMask);
    expect(unchanged.equals(alreadyOrientedMask)).toBe(true);
  });

  it('extracts images from non-first candidates and Responses image_generation_call payloads, and forwards multi-image edits', async () => {
    const samplePng = await sharp({ create: { width: 8, height: 8, channels: 4, background: '#112233' } }).png().toBuffer();
    const b64 = samplePng.toString('base64');
    const dataUri1 = `data:image/png;base64,${b64}`;
    const dataUri2 = `data:image/png;base64,${b64}`;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          output: [
            { type: 'reasoning', summary: [{ type: 'summary_text', text: 'thinking...' }] },
            { type: 'image_generation_call', status: 'completed', output_format: 'png', result: b64 },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    try {
      const provider = new CustomOpenAICompatibleProvider(
        { 'gpt-image-1': { textToImage: true, imageToImage: true, strength: false } },
        'openai-images',
      );
      const result = await provider.generate(
        {
          model: 'gpt-image-1',
          prompt: 'combine two reference images',
          sourceImage: dataUri1,
          sourceImages: [dataUri1, dataUri2],
        },
        { apiKey: 'test-key', baseUrl: 'https://relay.example.test/v1' },
      );

      expect(result.imageUrl).toBe(`data:image/png;base64,${b64}`);
      const formBody = fetchSpy.mock.calls[0]?.[1]?.body as FormData;
      expect(formBody).toBeInstanceOf(FormData);
      expect(formBody.getAll('image')).toHaveLength(2);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('cleans HTML tags from prompt descriptions and falls back to built-in prompts when remote sources fail', async () => {
    expect(cleanPromptDisplayText('<p>面部特征分析 &amp; <b>眼镜搭配</b><br/>指南</p>')).toBe(
      '面部特征分析 & 眼镜搭配\n指南',
    );
    expect(BUILTIN_PROMPT_LIBRARY_ITEMS.length).toBeGreaterThanOrEqual(6);

    let clock = 1_000_000;
    const failingFetcher = vi.fn().mockRejectedValue(new Error('network offline'));
    const service = new PromptLibraryService(
      [{ id: 'banana-prompt-quicker', name: 'Banana', url: 'https://example.test/prompts.json', homepage: 'https://example.test' }],
      failingFetcher as never,
      () => clock,
    );
    // Avoid DB call in unit test by stubbing loadConfiguredSources
    vi.spyOn(service, 'loadConfiguredSources').mockResolvedValue(service.getSources());

    const first = await service.search({});
    expect(first.items.length).toBe(BUILTIN_PROMPT_LIBRARY_ITEMS.length);
    expect(first.sources[0]?.syncStatus).toBe('failed');
    expect(failingFetcher).toHaveBeenCalledTimes(1);

    // Advance 61 seconds (> 60s error retry cooldown, < 1h success TTL) -> should retry!
    clock += 61_000;
    await service.search({});
    expect(failingFetcher).toHaveBeenCalledTimes(2);
  });

  it('uses the same protected retention policy for the legacy CLI', async () => {
    const service={previewMediaCleanup:vi.fn(),executeMediaCleanup:vi.fn()};
    await retention.runRetention({apply:true},service);
    expect(service.executeMediaCleanup).toHaveBeenCalledWith({scope:'policy',trigger:'auto'});
  });

  it('builds a deterministic SHA-revisioned ModelCatalogView and tracks P50/P95 stage latencies in RealtimeMonitorService', () => {
    const view1 = buildModelCatalogView({
      defaultProvider: 'custom-c2a',
      defaultModel: 'gpt-image-1',
      generatedAt: '2026-11-16T00:00:00.000Z',
      entries: [
        {
          provider: 'custom-c2a',
          providerLabel: 'ChatGPT2API',
          model: 'gpt-image-1',
          displayName: 'GPT Image 1',
          group: 'image',
          capabilities: { textToImage: true, imageToImage: true, strength: false, maskEditing: true },
          aspectRatios: ['1:1', '3:4', '4:3'],
          qualities: ['low', 'medium', 'high'],
          resolutions: ['1k', '2k', '4k'],
          supportsMultiReference: true,
          supportsNativeMask: true,
          supportsHighResolution: true,
        },
      ],
    });
    const view2 = buildModelCatalogView({
      defaultProvider: 'custom-c2a',
      defaultModel: 'gpt-image-1',
      generatedAt: '2026-11-16T01:00:00.000Z',
      entries: view1.models,
    });
    expect(view1.revision).toBe(view2.revision);
    expect(view1.capabilities.multiReferenceModels).toEqual(['custom-c2a/gpt-image-1']);
    expect(view1.capabilities.nativeMaskModels).toEqual(['custom-c2a/gpt-image-1']);
    expect(view1.capabilities.highResolutionImageModels).toEqual(['custom-c2a/gpt-image-1']);

    const monitor = new RealtimeMonitorService();
    monitor.recordStart({ id: 'call-1', provider: 'custom-c2a', model: 'gpt-image-1', attempt: 1 });
    monitor.recordPhase('call-1', 'generate');
    expect(monitor.snapshot().activeCount).toBe(1);
    expect(monitor.snapshot().activeCalls[0]?.phase).toBe('generate');

    monitor.recordFinish({
      id: 'call-1',
      provider: 'custom-c2a',
      model: 'gpt-image-1',
      status: 'completed',
      durationMs: 4200,
      timings: { request: 120, generate: 3800, download: 280 },
    });
    monitor.recordFinish({
      id: 'call-2',
      provider: 'custom-c2a',
      model: 'gpt-image-1',
      status: 'failed',
      durationMs: 900,
      timings: { request: 100, generate: 800 },
      failureCode: 'upstream_rate_limit',
    });

    const snap = monitor.snapshot();
    expect(snap.activeCount).toBe(0);
    expect(snap.stageLatencies.total.p50Ms).toBe(4200);
    expect(snap.stageLatencies.generate.sampleCount).toBe(2);
    expect(snap.failureBreakdown).toEqual({ upstream_rate_limit: 1 });
  });

  it('distinguishes 503 no_available_account contention, 429 insufficient_quota exhaustion, and 400 upstream_text_reply', async () => {
    vi.useFakeTimers();
    try {
      // 1. 503 no_available_account -> 4 attempts (6s + 15s + 25s), retryable: true, classified as upstream_account_unavailable
      const contentionFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(
        JSON.stringify({
          error: {
            message: 'The image generation tool encountered an error. Please try again.',
            type: 'server_error',
            param: null,
            code: 'no_available_account',
          },
        }),
        { status: 503, headers: { 'content-type': 'application/json' } },
      ));
      const c2aProvider = new CustomOpenAICompatibleProvider(
        { 'gpt-image-2': { textToImage: true, imageToImage: true, strength: false } },
        'openai-images',
      );
      const contentionPromise = c2aProvider.generate(
        { model: 'gpt-image-2', prompt: 'ceramic bowl' },
        { apiKey: 'test-key', baseUrl: 'https://relay.example.test/v1' },
      ).then(() => null, err => err);
      await vi.advanceTimersByTimeAsync(46_000);
      const contentionErr = await contentionPromise;
      expect(contentionFetch).toHaveBeenCalledTimes(4);
      const classifiedContention = classifyImageFailure(contentionErr);
      expect(classifiedContention.code).toBe('upstream_account_unavailable');
      expect(classifiedContention.retryable).toBe(true);
      expect(classifiedContention.diagnostics.upstream_error_code).toBe('no_available_account');
      contentionFetch.mockRestore();

      // 2. 429 insufficient_quota -> 1 attempt (no same-pool retry), retryable: false, but eligible for cross-channel failover
      const quotaFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(
        JSON.stringify({
          error: {
            message: 'No image generation quota is currently available.',
            type: 'insufficient_quota',
            param: null,
            code: 'insufficient_quota',
          },
        }),
        { status: 429, headers: { 'content-type': 'application/json' } },
      ));
      const quotaErr = await c2aProvider.generate(
        { model: 'gpt-image-2', prompt: 'ceramic bowl' },
        { apiKey: 'test-key', baseUrl: 'https://relay.example.test/v1' },
      ).then(() => null, err => err);
      expect(quotaFetch).toHaveBeenCalledTimes(1);
      const classifiedQuota = classifyImageFailure(quotaErr);
      expect(classifiedQuota.code).toBe('upstream_quota_exceeded');
      expect(classifiedQuota.retryable).toBe(false);
      expect(isFailoverEligible(classifiedQuota.diagnostics)).toBe(true);
      quotaFetch.mockRestore();

      // 3. 400 upstream_text_reply (even containing words like "quality" or "safety") -> text_review_only, retryable: false
      const textReplyFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(
        JSON.stringify({
          error: {
            message: 'Could you clarify the target size, quality, and safety details of the product?',
            type: 'invalid_request_error',
            param: null,
            code: 'upstream_text_reply',
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } },
      ));
      const textReplyErr = await c2aProvider.generate(
        { model: 'gpt-image-2', prompt: 'make it better' },
        { apiKey: 'test-key', baseUrl: 'https://relay.example.test/v1' },
      ).then(() => null, err => err);
      expect(textReplyFetch).toHaveBeenCalledTimes(1);
      const classifiedTextReply = classifyImageFailure(textReplyErr);
      expect(classifiedTextReply.code).toBe('text_review_only');
      expect(classifiedTextReply.retryable).toBe(false);
      textReplyFetch.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves multi-frame animated GIF output byte-for-byte in LocalImageStorage and accepts GIF reference inputs', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'c2a-animated-gif-'));
    try {
      const frame1 = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#ff0000' } }).raw().toBuffer();
      const frame2 = await sharp({ create: { width: 32, height: 32, channels: 4, background: '#0000ff' } }).raw().toBuffer();
      const stacked = Buffer.concat([frame1, frame2]);
      const animatedGif = await sharp(stacked, {
        raw: { width: 32, height: 64, channels: 4, pageHeight: 32 },
      }).gif({ delay: [100, 100], loop: 0 }).toBuffer();

      const preMeta = await sharp(animatedGif, { animated: true }).metadata();
      expect(preMeta.pages).toBe(2);

      const storage = new LocalImageStorage(root);
      const saved = await storage.save(
        'anim-test',
        { imageUrl: `data:image/gif;base64,${animatedGif.toString('base64')}`, mimeType: 'image/gif', duration: 120 },
        { width: 2048, height: 2048, upscale: true, limitFileSize: true, outputFormat: 'gif' },
      );
      expect(saved.imageUrl).toBe('/uploads/anim-test.gif');
      const diskGif = await readFile(path.join(root, 'anim-test.gif'));
      expect(diskGif.equals(animatedGif)).toBe(true);
      expect((await sharp(diskGif, { animated: true }).metadata()).pages).toBe(2);
      expect(getStoredImageMetadata(saved)).toMatchObject({
        originalWidth: 32,
        originalHeight: 32,
        outputWidth: 32,
        outputHeight: 32,
        upscaled: false,
        resized: false,
        outputFormat: 'gif',
      });
      const thumbMeta = await sharp(await readFile(path.join(root, 'thumbnails/anim-test.webp'))).metadata();
      expect(thumbMeta.format).toBe('webp');

      // Also verify GIF reference image upload via multipart /v1/images/edits
      const editFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({ data: [{ b64_json: animatedGif.toString('base64') }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
      try {
        const c2aProvider = new CustomOpenAICompatibleProvider(
          { 'gpt-image-2.6': { textToImage: true, imageToImage: true, strength: false } },
          'openai-images',
        );
        const editRes = await c2aProvider.generate(
          {
            model: 'gpt-image-2.6',
            prompt: 'keep animation smooth',
            outputFormat: 'gif',
            sourceImage: `data:image/gif;base64,${animatedGif.toString('base64')}`,
          },
          { apiKey: 'test-key', baseUrl: 'https://relay.example.test/v1' },
        );
        expect(editRes.mimeType).toBe('image/gif');
        const form = editFetch.mock.calls[0]?.[1]?.body as FormData;
        const imageBlob = form.get('image') as File;
        expect(imageBlob.type).toBe('image/gif');
        expect(imageBlob.name).toBe('source.gif');
      } finally {
        editFetch.mockRestore();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
