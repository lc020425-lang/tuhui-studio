import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  apiConfigFindMany: vi.fn(),
  sessionFindMany: vi.fn(),
  sessionFindFirst: vi.fn(),
  sessionCreate: vi.fn(),
  sessionUpdate: vi.fn(),
  turnFindMany: vi.fn(),
  turnFindFirst: vi.fn(),
  turnFindUnique: vi.fn(),
  turnCreate: vi.fn(),
  turnUpdateMany: vi.fn(),
  turnDelete: vi.fn(),
  genFindFirst: vi.fn(),
  generateImage: vi.fn(),
  stageStudioReference: vi.fn(),
  loadStagedReferenceBuffers: vi.fn(),
  saveImageChatImage: vi.fn(),
  deleteImageChatSession: vi.fn(),
}));

vi.mock('../src/utils/prisma', () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    apiConfig: { findMany: mocks.apiConfigFindMany },
    siteConfig: { findUnique: vi.fn().mockResolvedValue(null) },
    imageChatSession: {
      findMany: mocks.sessionFindMany,
      findFirst: mocks.sessionFindFirst,
      create: mocks.sessionCreate,
      update: mocks.sessionUpdate,
      updateMany: vi.fn(),
    },
    imageChatTurn: {
      findMany: mocks.turnFindMany,
      findFirst: mocks.turnFindFirst,
      findUnique: mocks.turnFindUnique,
      create: mocks.turnCreate,
      updateMany: mocks.turnUpdateMany,
      delete: mocks.turnDelete,
    },
    generatedImage: { findFirst: mocks.genFindFirst },
    $transaction: vi.fn(async (cb: (tx: unknown) => unknown) => cb({
      imageChatSession: {
        update: mocks.sessionUpdate,
        updateMany: vi.fn(),
      },
      imageChatTurn: {
        findFirst: mocks.turnFindFirst,
        create: mocks.turnCreate,
      },
    })),
  },
}));

vi.mock('../src/services/generation', () => ({
  generateImage: mocks.generateImage,
}));

vi.mock('../src/services/workspaceReferences', () => ({
  stageStudioReference: mocks.stageStudioReference,
  loadStagedReferenceBuffers: mocks.loadStagedReferenceBuffers,
}));

vi.mock('../src/services/imageChat', () => ({
  deleteImageChatSession: mocks.deleteImageChatSession,
}));

vi.mock('../src/services/imageChatHistory', async original => ({
  ...(await original() as Record<string, unknown>),
  saveImageChatImage: mocks.saveImageChatImage,
}));

import {
  buildGeminiGenerateContentBody,
  extractGeminiMetadata,
  geminiImageConfig,
  geminiModelProfile,
} from '../src/services/aiProviders/gemini';
import {
  thoughtTextFromParts,
  toGeminiContents,
} from '../src/services/imageChatHistory';
import { geminiStudioRouter } from '../src/modules/gemini-studio/router';
import { errorHandler } from '../src/middleware/errorHandler';
import { getJwtSecret } from '../src/config/environment';

const app = express();
app.use(express.json({ limit: '16mb' }));
app.use('/api/gemini-studio', geminiStudioRouter);
app.use(errorHandler);

const userToken = () => jwt.sign(
  { userId: 'u-studio', tokenType: 'user', tokenVersion: 1 },
  getJwtSecret(),
);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.userFindUnique.mockResolvedValue({
    id: 'u-studio',
    username: 'studio-user',
    tokenVersion: 1,
    isActive: true,
    canUseWorkspace: true,
    canUseGallery: true,
  });
  mocks.apiConfigFindMany.mockResolvedValue([
    {
      provider: 'custom-891e5549-80a0-4bcb-b148-3ef9e67726f2',
      displayName: 'Gemini',
      apiProtocol: 'gemini',
      models: JSON.stringify([
        'gemini-2.0-flash-exp-image',
        'gemini-3.1-flash-image',
        'gemini-3-pro-image',
        'gemini-nano-banana-2.1',
      ]),
      proxyUrl: null,
    },
  ]);
  mocks.loadStagedReferenceBuffers.mockResolvedValue([]);
  mocks.saveImageChatImage.mockResolvedValue('/uploads/image-chat/sess-1/ref-1.png');
});

describe('Gemini native provider capabilities', () => {
  it('profiles Nano Banana 2.1, Gemini 3 Pro Image, and deprecated models accurately', () => {
    const nb21 = geminiModelProfile('gemini-nano-banana-2.1');
    expect(nb21.badge).toBe('Nano Banana 2.1');
    expect(nb21.maxReferences).toBe(14);
    expect(nb21.supportedSizes).toEqual(['1K', '2K', '4K']);
    expect(nb21.supportedRatios).toContain('4:1');
    expect(nb21.supportedRatios).toContain('1:8');
    expect(nb21.supportsThinking).toBe(true);
    expect(nb21.supportsGoogleSearch).toBe(true);
    expect(nb21.deprecated).toBe(false);

    const pro = geminiModelProfile('gemini-3-pro-image');
    expect(pro.badge).toBe('Nano Banana Pro');
    expect(pro.maxReferences).toBe(14);
    expect(pro.supportedRatios).toContain('21:9');
    expect(pro.supportedRatios).not.toContain('8:1');

    const flash31 = geminiModelProfile('gemini-3.1-flash-image');
    expect(flash31.deprecated).toBe(false);
    expect(flash31.recommendedReplacement).toBeUndefined();

    const flash25 = geminiModelProfile('gemini-2.5-flash-image');
    expect(flash25.deprecated).toBe(false);
    expect(flash25.recommendedReplacement).toBeUndefined();

    const legacy = geminiModelProfile('gemini-2.0-flash-exp-image');
    expect(legacy.deprecated).toBe(true);
    expect(legacy.recommendedReplacement).toBe('gemini-nano-banana-2.1');
  });

  it('builds native generateContent bodies with thinkingConfig, googleSearch, systemInstruction, and 4K panoramic config', () => {
    const body = buildGeminiGenerateContentBody({
      prompt: 'banner',
      model: 'gemini-nano-banana-2.1',
      aspectRatio: '4:1',
      imageSize: '4K',
      geminiThinkingLevel: 'high',
      geminiIncludeThoughts: true,
      geminiGoogleSearch: true,
      geminiSystemInstruction: 'Follow brand rules',
      seed: 42,
    }, [{ text: 'banner' }]);

    expect(body).toEqual({
      systemInstruction: { parts: [{ text: 'Follow brand rules' }] },
      contents: [{ role: 'user', parts: [{ text: 'banner' }] }],
      tools: [{ googleSearch: {} }],
      generationConfig: {
        responseModalities: ['TEXT', 'IMAGE'],
        imageConfig: { aspectRatio: '4:1', imageSize: '4K' },
        thinkingConfig: { thinkingLevel: 'HIGH', includeThoughts: true },
        seed: 42,
      },
    });

    // Lite models drop unsupported thinking/search fields cleanly
    const liteBody = buildGeminiGenerateContentBody({
      prompt: 'fast',
      model: 'gemini-3.1-flash-lite-image',
      geminiThinkingLevel: 'high',
      geminiGoogleSearch: true,
    }, [{ text: 'fast' }]);
    expect(liteBody.tools).toBeUndefined();
    expect((liteBody.generationConfig as Record<string, unknown>).thinkingConfig).toBeUndefined();
    expect(geminiImageConfig({ prompt: 'wide', model: 'gemini-nano-banana-2.1', width: 4096, height: 1024 }))
      .toEqual({ aspectRatio: '4:1', imageSize: '4K' });
  });

  it('sanitizes grounding sources and extracts usage + thought summaries', () => {
    const meta = extractGeminiMetadata({
      candidates: [{
        groundingMetadata: {
          webSearchQueries: ['specialty coffee regions'],
          groundingChunks: [
            { web: { title: 'Coffee Guide', uri: 'https://example.com/coffee' } },
            { web: { title: 'Bad Link', uri: 'javascript:alert(1)' } },
            { web: { title: 'Dup', uri: 'https://example.com/coffee' } },
          ],
        },
      }],
      usageMetadata: {
        promptTokenCount: 26,
        candidatesTokenCount: 906,
        thoughtsTokenCount: 1536,
        totalTokenCount: 2468,
      },
    });
    expect(meta.grounding).toEqual({
      webSearchQueries: ['specialty coffee regions'],
      sources: [{ title: 'Coffee Guide', uri: 'https://example.com/coffee' }],
    });
    expect(meta.usage?.thoughtsTokenCount).toBe(1536);

    expect(thoughtTextFromParts([
      { text: 'Step 1: layout', thought: true },
      { text: 'Visible reply' },
      { text: 'Step 2: verify', thought: true },
    ])).toBe('Step 1: layout\n\nStep 2: verify');
  });

  it('interleaves role labels before tagged reference images while preserving plain replay', () => {
    const contents = toGeminiContents([], {
      userText: 'combine subject and scene',
      referenceImages: [
        { url: '/a.png', mimeType: 'image/png', accessToken: 't1', role: 'subject', label: '主瓶身' },
        { url: '/b.png', mimeType: 'image/jpeg', accessToken: 't2' },
      ],
    }, url => `b64:${url}`);

    expect(contents[0].parts).toEqual([
      { text: 'combine subject and scene' },
      { text: '[参考图 1 · 商品/主体参考：主瓶身]' },
      { inlineData: { mimeType: 'image/png', data: 'b64:/a.png' } },
      { inlineData: { mimeType: 'image/jpeg', data: 'b64:/b.png' } },
    ]);
  });
});

describe('/api/gemini-studio HTTP routes', () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const turnId = '22222222-2222-4222-8222-222222222222';
  const refId = '33333333-3333-4333-8333-333333333333';

  it('enforces authentication and workspace permission', async () => {
    expect((await request(app).get('/api/gemini-studio/models')).status).toBe(401);
    mocks.userFindUnique.mockResolvedValueOnce({
      id: 'u-studio', username: 'studio-user', tokenVersion: 1, isActive: true, canUseWorkspace: false,
    });
    expect((await request(app).get('/api/gemini-studio/models').set('Authorization', `Bearer ${userToken()}`)).status).toBe(403);
  });

  it('lists Gemini models sorted with Nano Banana 2.1 first and deprecated last', async () => {
    const res = await request(app)
      .get('/api/gemini-studio/models')
      .set('Authorization', `Bearer ${userToken()}`);
    expect(res.status).toBe(200);
    expect(res.body.models.map((m: { model: string }) => m.model)).toEqual([
      'gemini-nano-banana-2.1',
      'gemini-3-pro-image',
      'gemini-3.1-flash-image',
      'gemini-2.0-flash-exp-image',
    ]);
  });

  it('creates a session defaulting to 2K and rejects unsupported panoramic ratio on Gemini 3 Pro', async () => {
    mocks.sessionCreate.mockResolvedValueOnce({
      id: sessionId,
      title: 'Banner',
      provider: 'custom-891e5549-80a0-4bcb-b148-3ef9e67726f2',
      model: 'gemini-nano-banana-2.1',
      aspectRatio: '4:1',
      imageSize: '2K',
      createdAt: new Date('2026-11-27T08:00:00Z'),
      updatedAt: new Date('2026-11-27T08:00:00Z'),
      _count: { turns: 0 },
      turns: [],
    });

    const ok = await request(app)
      .post('/api/gemini-studio/sessions')
      .set('Authorization', `Bearer ${userToken()}`)
      .send({
        provider: 'custom-891e5549-80a0-4bcb-b148-3ef9e67726f2',
        model: 'gemini-nano-banana-2.1',
        title: 'Banner',
        aspectRatio: '4:1',
      });
    expect(ok.status).toBe(201);
    expect(ok.body.session.imageSize).toBe('2K');
    expect(ok.body.session.aspectRatio).toBe('4:1');

    const rejected = await request(app)
      .post('/api/gemini-studio/sessions')
      .set('Authorization', `Bearer ${userToken()}`)
      .send({
        provider: 'custom-891e5549-80a0-4bcb-b148-3ef9e67726f2',
        model: 'gemini-3-pro-image',
        aspectRatio: '8:1',
      });
    expect(rejected.status).toBe(400);
  });

  it('submits a turn with thinkingLevel, googleSearch, systemInstruction, and staged role-tagged references', async () => {
    mocks.sessionFindFirst.mockResolvedValueOnce({
      id: sessionId,
      title: '',
      provider: 'custom-891e5549-80a0-4bcb-b148-3ef9e67726f2',
      model: 'gemini-nano-banana-2.1',
      aspectRatio: '4:1',
      imageSize: '2K',
      createdAt: new Date('2026-11-27T08:00:00Z'),
      updatedAt: new Date('2026-11-27T08:00:00Z'),
      _count: { turns: 0 },
      turns: [],
    });
    mocks.turnFindFirst.mockResolvedValue(null);
    mocks.loadStagedReferenceBuffers.mockResolvedValueOnce([
      { id: refId, mime: 'image/png', bytes: Buffer.from([1, 2, 3]) },
    ]);
    mocks.turnCreate.mockResolvedValueOnce({ id: turnId });
    mocks.generateImage.mockResolvedValueOnce({ id: 'gen-1', imageUrl: '', duration: 0, pending: true });
    mocks.turnFindUnique.mockResolvedValueOnce({
      id: turnId,
      sessionId,
      parentTurnId: null,
      position: 1,
      userText: '4:1 电商通栏横幅',
      referenceImages: JSON.stringify([
        { url: '/uploads/image-chat/sess-1/ref-1.png', mimeType: 'image/png', accessToken: 'tok', role: 'subject', label: '精华瓶' },
      ]),
      generationId: 'gen-1',
      status: 'pending',
      modelParts: '[]',
      modelText: '',
      error: '',
      aspectRatio: '4:1',
      imageSize: '4K',
      createdAt: new Date('2026-11-27T08:01:00Z'),
      completedAt: null,
      generation: {
        status: 'pending',
        error: null,
        imageUrl: '',
        thumbnailUrl: '',
        isPublic: true,
        accessToken: 'g-tok',
        width: 4096,
        height: 1024,
        duration: 0,
        diagnostics: '{}',
        jobPayload: JSON.stringify({
          geminiThinkingLevel: 'high',
          geminiIncludeThoughts: true,
          geminiGoogleSearch: true,
          geminiSystemInstruction: '商业大片',
          negPrompt: '水印',
          seed: 7,
        }),
      },
    });

    const res = await request(app)
      .post(`/api/gemini-studio/sessions/${sessionId}/turns`)
      .set('Authorization', `Bearer ${userToken()}`)
      .send({
        text: '4:1 电商通栏横幅',
        negativePrompt: '水印',
        systemInstruction: '商业大片',
        aspectRatio: '4:1',
        imageSize: '4K',
        thinkingLevel: 'high',
        includeThoughts: true,
        googleSearch: true,
        seed: 7,
        references: [{ referenceId: refId, role: 'subject', label: '精华瓶' }],
      });

    expect(res.status).toBe(201);
    expect(mocks.generateImage).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'custom-891e5549-80a0-4bcb-b148-3ef9e67726f2',
        model: 'gemini-nano-banana-2.1',
        width: 4096,
        height: 1024,
        negPrompt: '水印',
        seed: 7,
        chatTurnId: turnId,
        geminiThinkingLevel: 'high',
        geminiIncludeThoughts: true,
        geminiGoogleSearch: true,
        geminiSystemInstruction: '商业大片',
      }),
      expect.any(String),
      'u-studio',
      { action: 'gemini-studio' },
    );
    expect(res.body.turn.thinkingLevel).toBe('high');
    expect(res.body.turn.googleSearch).toBe(true);
    expect(res.body.turn.references[0].role).toBe('subject');
    expect(res.body.turn.references[0].label).toBe('精华瓶');
  });

  it('clamps unsupported aspectRatio and imageSize when switching session model without specifying new dimensions', async () => {
    mocks.apiConfigFindMany.mockResolvedValue([
      {
        provider: 'custom-891e5549-80a0-4bcb-b148-3ef9e67726f2',
        displayName: 'Gemini',
        apiProtocol: 'gemini',
        models: JSON.stringify([
          'gemini-2.5-flash-image',
          'gemini-3-pro-image',
          'gemini-nano-banana-2.1',
        ]),
        proxyUrl: null,
      },
    ]);
    mocks.sessionFindFirst.mockResolvedValueOnce({
      id: sessionId,
      title: 'Banner',
      provider: 'custom-891e5549-80a0-4bcb-b148-3ef9e67726f2',
      model: 'gemini-nano-banana-2.1',
      aspectRatio: '1:8',
      imageSize: '4K',
      createdAt: new Date('2026-11-27T08:00:00Z'),
      updatedAt: new Date('2026-11-27T08:00:00Z'),
      _count: { turns: 0 },
      turns: [],
    });
    mocks.sessionUpdate.mockImplementationOnce(async ({ data }: { data: Record<string, unknown> }) => ({
      id: sessionId,
      title: 'Banner',
      provider: String(data.provider),
      model: String(data.model),
      aspectRatio: String(data.aspectRatio),
      imageSize: String(data.imageSize),
      createdAt: new Date('2026-11-27T08:00:00Z'),
      updatedAt: new Date('2026-11-27T08:05:00Z'),
      _count: { turns: 0 },
      turns: [],
    }));

    const res = await request(app)
      .patch(`/api/gemini-studio/sessions/${sessionId}`)
      .set('Authorization', `Bearer ${userToken()}`)
      .send({ model: 'gemini-2.5-flash-image' });

    expect(res.status).toBe(200);
    expect(mocks.sessionUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        model: 'gemini-2.5-flash-image',
        aspectRatio: '1:1',
        imageSize: '1K',
      }),
    }));
    expect(res.body.session.aspectRatio).toBe('1:1');
    expect(res.body.session.imageSize).toBe('1K');
  });
});
