import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ configs: vi.fn(), turns: vi.fn() }));
vi.mock('../src/utils/prisma', () => ({ prisma: {
  apiConfig: { findMany: mocks.configs },
  imageChatTurn: { findMany: mocks.turns },
} }));

import { imageChatDimensions, listImageChatModels, turnView } from '../src/services/imageChat';
import {
  finalImagePartIndex,
  loadImageChatBranch,
  modelTextFromParts,
  selectHistoryWindow,
  toGeminiContents,
  toStoredModelParts,
  type ImageChatHistoryTurn,
} from '../src/services/imageChatHistory';

function turn(id: string, imageUrl: string, signature = `sig-${id}`): ImageChatHistoryTurn {
  return {
    id,
    userText: `instruction ${id}`,
    referenceImages: [],
    modelParts: [
      { text: `here is ${id}` },
      { storedImage: { url: imageUrl, mimeType: 'image/png' }, thoughtSignature: signature },
    ],
  };
}

const current = { userText: 'make the sky purple', referenceImages: [] };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('image chat history window', () => {
  const sizes: Record<string, number> = { '/a.png': 4, '/b.png': 4, '/c.png': 4, '/d.png': 4 };
  const branch = [turn('a', '/a.png'), turn('b', '/b.png'), turn('c', '/c.png'), turn('d', '/d.png')];

  it('keeps the newest turns that fit, as a contiguous suffix', () => {
    const window = selectHistoryWindow(branch, current, url => sizes[url], { maxTurns: 10, maxInlineBytes: 9 });
    expect(window.map(item => item.id)).toEqual(['c', 'd']);
  });

  it('caps the number of replayed turns', () => {
    const window = selectHistoryWindow(branch, current, url => sizes[url], { maxTurns: 3, maxInlineBytes: 1_000 });
    expect(window.map(item => item.id)).toEqual(['b', 'c', 'd']);
  });

  it('always keeps the parent, even when it alone exceeds the budget', () => {
    const window = selectHistoryWindow(branch, current, () => 50, { maxTurns: 6, maxInlineBytes: 10 });
    expect(window.map(item => item.id)).toEqual(['d']);
  });

  it('counts the current turn references against the budget', () => {
    const withReference = { userText: 'add this logo', referenceImages: [{ url: '/logo.png', mimeType: 'image/png', accessToken: '' }] };
    const window = selectHistoryWindow(branch, withReference, url => (url === '/logo.png' ? 5 : 4), { maxTurns: 6, maxInlineBytes: 13 });
    expect(window.map(item => item.id)).toEqual(['c', 'd']);
  });
});

describe('Gemini contents replay', () => {
  it('replays model parts verbatim and restores stored images as inlineData', () => {
    const history = [turn('a', '/a.png')];
    history[0].modelParts.unshift({ text: 'drafting', thought: true, thoughtSignature: 'thought-sig' });
    const contents = toGeminiContents(history, {
      userText: 'now add a hat',
      referenceImages: [{ url: '/hat.jpg', mimeType: 'image/jpeg', accessToken: 'token' }],
    }, url => `base64:${url}`);

    expect(contents).toEqual([
      { role: 'user', parts: [{ text: 'instruction a' }] },
      { role: 'model', parts: [
        { text: 'drafting', thought: true, thoughtSignature: 'thought-sig' },
        { text: 'here is a' },
        { inlineData: { mimeType: 'image/png', data: 'base64:/a.png' }, thoughtSignature: 'sig-a' },
      ] },
      { role: 'user', parts: [{ text: 'now add a hat' }, { inlineData: { mimeType: 'image/jpeg', data: 'base64:/hat.jpg' } }] },
    ]);
  });

  it('stores inline images by reference and keeps every other field', async () => {
    const saved: string[] = [];
    const parts = await toStoredModelParts([
      { text: 'A cat in a hat.' },
      { inlineData: { mimeType: 'image/png', data: 'AAAA' }, thoughtSignature: 'sig-1' },
      { inline_data: { mime_type: 'image/webp', data: 'BBBB' }, futureField: 1 },
    ], async (image, index) => {
      saved.push(`${index}:${image.mimeType}:${image.data}`);
      return `/uploads/part-${index}`;
    });

    expect(saved).toEqual(['1:image/png:AAAA', '2:image/webp:BBBB']);
    expect(parts).toEqual([
      { text: 'A cat in a hat.' },
      { thoughtSignature: 'sig-1', storedImage: { url: '/uploads/part-1', mimeType: 'image/png' } },
      { futureField: 1, storedImage: { url: '/uploads/part-2', mimeType: 'image/webp' } },
    ]);
  });

  it('shows the last non-thought image and only visible text', () => {
    const parts = [
      { text: 'thinking', thought: true },
      { inlineData: { mimeType: 'image/png', data: 'draft' }, thought: true },
      { text: 'Done: ' },
      { inlineData: { mimeType: 'image/png', data: 'final' } },
      { text: 'enjoy.' },
    ];
    expect(finalImagePartIndex(parts)).toBe(3);
    expect(finalImagePartIndex([{ text: 'no image' }])).toBe(-1);
    expect(modelTextFromParts(parts)).toBe('Done: enjoy.');
  });
});

describe('image chat branch loading', () => {
  it('walks parents back to the root in order', async () => {
    mocks.turns.mockResolvedValue([
      { id: 'c', parentTurnId: 'a', status: 'completed', userText: 'c', referenceImages: '[]', modelParts: '[]' },
      { id: 'a', parentTurnId: null, status: 'completed', userText: 'a', referenceImages: '[]', modelParts: '[{"text":"a"}]' },
      { id: 'b', parentTurnId: 'a', status: 'completed', userText: 'b', referenceImages: '[]', modelParts: '[]' },
    ]);
    const branch = await loadImageChatBranch('session', 'c');
    expect(branch.map(item => item.id)).toEqual(['a', 'c']);
    expect(branch[0].modelParts).toEqual([{ text: 'a' }]);
    await expect(loadImageChatBranch('session', null)).resolves.toEqual([]);
  });

  it('refuses to continue from an unfinished turn', async () => {
    mocks.turns.mockResolvedValue([{ id: 'a', parentTurnId: null, status: 'running', userText: 'a', referenceImages: '[]', modelParts: '[]' }]);
    await expect(loadImageChatBranch('session', 'a')).rejects.toThrow('unfinished');
  });
});

describe('image chat sessions', () => {
  it('lists only Gemini-native image models', async () => {
    mocks.configs.mockResolvedValue([
      { provider: 'gemini', displayName: null, apiProtocol: 'openai-images', models: '["gemini-3-pro-image","imagen-4.0-generate-001"]', proxyUrl: 'encrypted' },
      { provider: 'custom-gemini-relay', displayName: 'Sub2API Gemini', apiProtocol: 'gemini', models: '["gemini-nano-banana-2.1","gemini-2.5-flash"]', proxyUrl: null },
      { provider: 'custom-gpt-images', displayName: 'GPT', apiProtocol: 'openai-images', models: '["gemini-3-pro-image"]', proxyUrl: null },
    ]);
    await expect(listImageChatModels()).resolves.toEqual([
      { provider: 'gemini', label: 'Google Gemini', model: 'gemini-3-pro-image' },
      { provider: 'custom-gemini-relay', label: 'Sub2API Gemini', model: 'gemini-nano-banana-2.1' },
    ]);
  });

  it('skips the built-in Gemini provider without its required proxy', async () => {
    mocks.configs.mockResolvedValue([
      { provider: 'gemini', displayName: null, apiProtocol: 'openai-images', models: '["gemini-3-pro-image"]', proxyUrl: '' },
    ]);
    await expect(listImageChatModels()).resolves.toEqual([]);
  });

  it('records a nominal size from ratio and resolution', () => {
    expect(imageChatDimensions('1:1', '1K')).toEqual({ width: 1024, height: 1024 });
    expect(imageChatDimensions('16:9', '2K')).toEqual({ width: 2048, height: 1152 });
    expect(imageChatDimensions('9:16', '4K')).toEqual({ width: 2304, height: 4096 });
  });

  it('shows task progress and failures while a turn is unfinished', () => {
    const base = {
      id: 't', parentTurnId: null, position: 1, userText: 'x', referenceImages: '[{"url":"/uploads/image-chat/r.png","mimeType":"image/png","accessToken":"tok"}]',
      generationId: 'g', modelText: '', error: '', aspectRatio: '1:1', imageSize: '1K',
      createdAt: new Date('2026-10-15T00:00:00Z'), completedAt: null,
    };
    const generation = { status: 'failed', error: 'quota exceeded', imageUrl: '', thumbnailUrl: '', isPublic: false, accessToken: 'secret' };
    const failed = turnView({ ...base, status: 'pending', generation });
    expect(failed.status).toBe('failed');
    expect(failed.error).toBe('quota exceeded');
    expect(failed.referenceImageUrls).toEqual(['/uploads/image-chat/r.png?access_token=tok']);

    const done = turnView({ ...base, status: 'completed', generation: { ...generation, status: 'completed', imageUrl: '/uploads/g.png', thumbnailUrl: '/uploads/thumbnails/g.webp' } });
    expect(done.imageUrl).toBe('/uploads/g.png?access_token=secret');
    expect(done.thumbnailUrl).toBe('/uploads/thumbnails/g.webp?access_token=secret');
  });
});
