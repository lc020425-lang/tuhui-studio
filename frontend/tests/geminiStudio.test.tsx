import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { useUserStore } from '../src/store';

const mocks = vi.hoisted(() => ({
  getGeminiStudioModels: vi.fn(),
  listGeminiStudioSessions: vi.fn(),
  createGeminiStudioSession: vi.fn(),
  getGeminiStudioSession: vi.fn(),
  updateGeminiStudioSession: vi.fn(),
  deleteGeminiStudioSession: vi.fn(),
  stageGeminiStudioReference: vi.fn(),
  submitGeminiStudioTurn: vi.fn(),
  getGeminiStudioTurn: vi.fn(),
  getCurrentUser: vi.fn(),
  getImageModelProviders: vi.fn(),
  getVideoModelProviders: vi.fn(),
}));

vi.mock('../src/modules/gemini-studio/api', () => ({
  getGeminiStudioModels: mocks.getGeminiStudioModels,
  listGeminiStudioSessions: mocks.listGeminiStudioSessions,
  createGeminiStudioSession: mocks.createGeminiStudioSession,
  getGeminiStudioSession: mocks.getGeminiStudioSession,
  updateGeminiStudioSession: mocks.updateGeminiStudioSession,
  deleteGeminiStudioSession: mocks.deleteGeminiStudioSession,
  stageGeminiStudioReference: mocks.stageGeminiStudioReference,
  submitGeminiStudioTurn: mocks.submitGeminiStudioTurn,
  getGeminiStudioTurn: mocks.getGeminiStudioTurn,
}));

vi.mock('../src/api', async original => ({
  ...(await original() as Record<string, unknown>),
  getCurrentUser: mocks.getCurrentUser,
  getImageModelProviders: mocks.getImageModelProviders,
  getVideoModelProviders: mocks.getVideoModelProviders,
}));

import { GeminiStudioPage } from '../src/pages/GeminiStudioPage';
import { handOffAsset } from '../src/services/assetHandoff';

const perms = {
  canUseWorkspace: true,
  canUseProductTools: true,
  canUseProductSuite: true,
  canUseGallery: true,
  canUseSharedPresets: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  useUserStore.getState().setAuth('tok-studio', 'alice');
  useUserStore.getState().applyProfile('tok-studio', { id: 'u1', username: 'alice', permissions: perms });
  mocks.getCurrentUser.mockResolvedValue({ id: 'u1', username: 'alice', permissions: perms });
  mocks.getImageModelProviders.mockResolvedValue([]);
  mocks.getVideoModelProviders.mockResolvedValue([]);
  mocks.getGeminiStudioModels.mockResolvedValue([
    {
      provider: 'custom-gemini',
      providerLabel: 'Gemini',
      model: 'gemini-nano-banana-2.1',
      badge: 'Nano Banana 2.1',
      maxReferences: 14,
      supportedRatios: ['1:1', '4:5', '5:4', '3:4', '4:3', '2:3', '3:2', '9:16', '16:9', '21:9', '1:4', '4:1', '1:8', '8:1'],
      supportedSizes: ['1K', '2K', '4K'],
      supportsThinking: true,
      supportsGoogleSearch: true,
      supportsMultiTurn: true,
      deprecated: false,
    },
  ]);
  mocks.listGeminiStudioSessions.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  useUserStore.getState().logout();
});

describe('GeminiStudioPage', () => {
  it('exposes full native Gemini controls and submits thinking, search grounding, panoramic 4:1, and 4K', async () => {
    const session = {
      id: 'sess-1',
      title: '超宽横幅',
      provider: 'custom-gemini',
      providerLabel: 'Gemini',
      model: 'gemini-nano-banana-2.1',
      modelBadge: 'Nano Banana 2.1',
      aspectRatio: '4:1',
      imageSize: '4K',
      createdAt: '2026-11-27T08:00:00Z',
      updatedAt: '2026-11-27T08:00:00Z',
      turnCount: 1,
      coverUrl: null,
    };
    mocks.createGeminiStudioSession.mockResolvedValueOnce(session);
    mocks.submitGeminiStudioTurn.mockResolvedValueOnce({
      id: 'turn-1',
      parentTurnId: null,
      position: 1,
      userText: '电商首页超宽横幅',
      references: [],
      generationId: 'gen-1',
      status: 'completed',
      phase: null,
      timings: null,
      imageUrl: '/uploads/banner.jpg',
      thumbnailUrl: '/uploads/thumbnails/banner.webp',
      outputWidth: 4128,
      outputHeight: 1024,
      durationMs: 24600,
      modelText: '已生成 4:1 超宽商业横幅。',
      thoughtText: '先规划右侧主体与左侧文字留白比例。',
      grounding: {
        webSearchQueries: ['skincare banner layout'],
        sources: [{ title: 'Design Reference', uri: 'https://example.com/design' }],
      },
      usage: { thoughtsTokenCount: 1536, totalTokenCount: 2468 },
      thinkingLevel: 'high',
      includeThoughts: true,
      googleSearch: true,
      systemInstruction: '商业大片',
      negativePrompt: '水印',
      seed: 42,
      error: '',
      aspectRatio: '4:1',
      imageSize: '4K',
      createdAt: '2026-11-27T08:01:00Z',
      completedAt: '2026-11-27T08:01:24Z',
    });

    render(<MemoryRouter><GeminiStudioPage /></MemoryRouter>);

    await waitFor(() => expect(screen.getByText('Nano Banana 2.1')).toBeInTheDocument());
    expect(screen.getByText('14 图融合')).toBeInTheDocument();
    expect(screen.getByText('原生 4K')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /GPT 电商工坊/ })).toHaveAttribute('href', '/workspace');

    // Select 4K, 4:1 panoramic banner ratio, enable Google Search, fill system instruction + negative + seed
    fireEvent.click(screen.getByRole('button', { name: /4K/ }));
    fireEvent.click(screen.getByRole('button', { name: /^4:1/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /启用实时联网参考/ }));
    fireEvent.change(screen.getByLabelText('系统级视觉指令'), { target: { value: '商业大片' } });
    fireEvent.change(screen.getByLabelText('排除元素'), { target: { value: '水印' } });
    fireEvent.change(screen.getByLabelText('随机种子'), { target: { value: '42' } });

    const input = screen.getByPlaceholderText(/输入你的画面描述/);
    fireEvent.change(input, { target: { value: '电商首页超宽横幅' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(mocks.submitGeminiStudioTurn).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(mocks.submitGeminiStudioTurn).toHaveBeenCalledTimes(1));
    expect(mocks.submitGeminiStudioTurn).toHaveBeenCalledWith('sess-1', expect.objectContaining({
      text: '电商首页超宽横幅',
      aspectRatio: '4:1',
      imageSize: '4K',
      thinkingLevel: 'high',
      includeThoughts: true,
      googleSearch: true,
      systemInstruction: '商业大片',
      negativePrompt: '水印',
      seed: 42,
    }));

    expect(await screen.findByText('4128 × 1024 · 原图无损')).toBeInTheDocument();
    expect(screen.getByText('已生成 4:1 超宽商业横幅。')).toBeInTheDocument();
    expect(screen.getByText('1536 thoughts tokens')).toBeInTheDocument();
    expect(screen.getByText('skincare banner layout')).toBeInTheDocument();

    // Expand thinking summary
    fireEvent.click(screen.getByRole('button', { name: /Gemini 思考过程/ }));
    expect(screen.getByText('先规划右侧主体与左侧文字留白比例。')).toBeInTheDocument();

    // Continuous editing context automatically locks to turn #1 and can detach
    expect(screen.getByText(/连续精修模式/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /脱离上文新起一图/ }));
    expect(screen.getByText(/独立新图模式/)).toBeInTheDocument();
  });

  it('receives a cross-engine handoff image from GPT studio and stages it as a product reference', async () => {
    mocks.stageGeminiStudioReference.mockResolvedValueOnce({ id: 'staged-ref-99' });
    handOffAsset('u1', 'gemini-studio', {
      imageDataUrl: 'data:image/png;base64,aGVsbG8=',
      prompt: '延展成 4:1 超宽品牌首屏横幅',
    });

    render(<MemoryRouter><GeminiStudioPage /></MemoryRouter>);

    await waitFor(() => expect(mocks.stageGeminiStudioReference).toHaveBeenCalledWith('data:image/png;base64,aGVsbG8='));
    expect(screen.getByPlaceholderText(/输入你的画面描述/)).toHaveValue('延展成 4:1 超宽品牌首屏横幅');
    expect(screen.getByLabelText('参考图 1 角色')).toHaveValue('subject');
  });

  it('hides panoramic hero badge and panoramic starter templates when the active model does not support 4:1/1:4', async () => {
    mocks.getGeminiStudioModels.mockResolvedValueOnce([
      {
        provider: 'custom-gemini',
        providerLabel: 'Gemini',
        model: 'gemini-3-pro-image',
        badge: 'Gemini 3 Pro Image',
        maxReferences: 14,
        supportedRatios: ['1:1', '4:5', '3:4', '4:3', '2:3', '3:2', '9:16', '16:9'],
        supportedSizes: ['1K', '2K', '4K'],
        supportsThinking: true,
        supportsGoogleSearch: true,
        supportsMultiTurn: true,
        deprecated: false,
      },
    ]);

    render(<MemoryRouter><GeminiStudioPage /></MemoryRouter>);

    await waitFor(() => expect(screen.getByText('Gemini 3 Pro Image')).toBeInTheDocument());
    expect(screen.queryByText('4:1 / 1:4 超宽长图')).toBeNull();
    expect(screen.queryByRole('button', { name: /超宽横幅 Banner/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /竖版详情长海报/ })).toBeNull();
    expect(screen.getByRole('button', { name: /14 图角色\/商品融合/ })).toBeInTheDocument();
  });
});
