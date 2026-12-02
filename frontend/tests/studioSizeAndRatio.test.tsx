import type * as ActualApi from '../src/api';
import type * as ActualModelDesignApi from '../src/modules/model-design/api';
import type * as ActualReferenceImages from '../src/services/referenceImages';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isOpenAIImageModel, modelQualityTokens } from '../src/modules/catalog/api';
import { galleryCardAspectRatio } from '../src/pages/GalleryPage';
import { compareAspectRatioStyle } from '../src/components/workspace/ResultCard';
import { useGenerateStore, useUserStore } from '../src/store';

const mocks = vi.hoisted(() => ({
  providers: vi.fn(),
  videoProviders: vi.fn(),
  config: vi.fn(),
  skills: vi.fn(),
  generate: vi.fn(),
  status: vi.fn(),
  profile: vi.fn(),
  lookup: vi.fn(),
  upload: vi.fn(),
  promptOptions: vi.fn(),
  keep: vi.fn(),
  viewed: vi.fn(),
  modelDesignStatus: vi.fn(),
  stageModelRef: vi.fn(),
  toReferenceDataUrl: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('../src/api', async original => ({
  ...(await original() as typeof ActualApi),
  getImageModelProviders: mocks.providers,
  getVideoModelProviders: mocks.videoProviders,
  getPublicSiteConfig: mocks.config,
  getAgentSkills: mocks.skills,
  generate: mocks.generate,
  getGenerateStatus: mocks.status,
  getCurrentUser: mocks.profile,
  getGenerationByIdempotencyKey: mocks.lookup,
  uploadWorkspaceReference: mocks.upload,
  getPromptOptions: mocks.promptOptions,
  keepGeneratedImage: mocks.keep,
  reportGenerationViewed: mocks.viewed,
}));

vi.mock('../src/modules/model-design/api', async original => ({
  ...(await original() as typeof ActualModelDesignApi),
  getModelDesignStatus: mocks.modelDesignStatus,
  stageModelReference: mocks.stageModelRef,
}));

vi.mock('../src/services/referenceImages', async original => ({
  ...(await original() as typeof ActualReferenceImages),
  toReferenceDataUrl: mocks.toReferenceDataUrl,
}));

vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { error: mocks.toastError, success: mocks.toastSuccess }),
}));

import { AgentImageGrid } from '../src/components/agent/AgentImageGrid';
import { AssetActions } from '../src/components/workspace/AssetActions';
import { ModelDesignPage } from '../src/pages/ModelDesignPage';
import { ProductImagePage } from '../src/pages/ProductImagePage';
import { takeAssetDraft } from '../src/services/assetHandoff';

const permissions = {
  canUseWorkspace: true,
  canUseProductTools: true,
  canUseProductSuite: true,
  canUseGallery: true,
  canUseSharedPresets: true,
};

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useUserStore.getState().setAuth('tok-ratio', 'ratio-user');
  useUserStore.getState().applyProfile('tok-ratio', { id: 'ratio-user', username: 'ratio-user', permissions });
  mocks.profile.mockResolvedValue({ id: 'ratio-user', username: 'ratio-user', permissions });
  mocks.config.mockResolvedValue({});
  mocks.skills.mockResolvedValue([]);
  mocks.videoProviders.mockResolvedValue([]);
  mocks.promptOptions.mockResolvedValue({ scenes: {}, categories: {}, styles: {}, productUnderstanding: { enabled: false, available: false } });
  mocks.modelDesignStatus.mockResolvedValue({
    external: { mode: 'disabled', enabled: false, sourceUrl: '', localMounted: false, error: '', counts: { poses: 0, costumes: 0, portraits: 0 } },
    team: { counts: { portrait: 0, costume: 0, pose: 0, product: 0 } },
  });
  mocks.upload.mockResolvedValue({ id: 'ref-1' });
  mocks.generate.mockResolvedValue({ id: 'gen-101', imageUrl: '', duration: 0, pending: true });
  mocks.status.mockResolvedValue({ id: 'gen-101', status: 'running', imageUrl: null, error: null, duration: 0 });
  mocks.viewed.mockResolvedValue({ success: true });
  mocks.keep.mockResolvedValue({ id: 'gen-101', kept: true, lifecycle: 'kept', keptAt: new Date().toISOString() });
  mocks.toReferenceDataUrl.mockResolvedValue('data:image/png;base64,Zm9v');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUserStore.getState().logout();
});

describe('catalog & layout helpers for sizes and aspect ratios', () => {
  it('strips vendor namespace prefixes in isOpenAIImageModel and modelQualityTokens', () => {
    expect(isOpenAIImageModel('openai/gpt-image-2.5')).toBe(true);
    expect(isOpenAIImageModel('relay/chatgpt-image-latest')).toBe(true);
    expect(isOpenAIImageModel('flux-pro')).toBe(false);
    expect(modelQualityTokens('openai/gpt-image-2.5')).toEqual(['auto', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(modelQualityTokens('openai/gpt-image-1.5')).toEqual(['auto', 'low', 'medium', 'high']);
  });

  it('doubles inline compare width ratio for portraits and clamps extreme gallery panoramas', () => {
    expect(Number(compareAspectRatioStyle('9:16'))).toBeCloseTo(1.125, 3);
    expect(Number(compareAspectRatioStyle('2:3'))).toBeCloseTo(1.3333, 3);
    expect(Number(galleryCardAspectRatio(4096, 512))).toBe(2.4);
    expect(Number(galleryCardAspectRatio(512, 4096))).toBe(0.45);
    expect(Number(galleryCardAspectRatio(1536, 2048))).toBe(0.75);
  });
});

describe('P0-1 ModelDesignPage default resolution behavior', () => {
  it('defaults to model default and omits resolution when imageOptions.resolutions is empty, then enables options when configured', async () => {
    mocks.providers.mockResolvedValue([
      {
        provider: 'custom-gpt',
        label: 'GPT 渠道',
        models: ['gpt-image-2.5', 'gemini-pro'],
        capabilities: {
          'gpt-image-2.5': { textToImage: true, imageToImage: true, strength: false },
          'gemini-pro': { textToImage: true, imageToImage: true, strength: false },
        },
        aspectRatios: { 'gpt-image-2.5': ['1:1', '3:4', '16:9'], 'gemini-pro': ['1:1', '3:4'] },
        imageOptions: {
          'gpt-image-2.5': { resolutions: [], qualities: [] },
          'gemini-pro': { resolutions: ['1k', '2k'], qualities: [] },
        },
      },
    ]);

    render(<MemoryRouter><ModelDesignPage /></MemoryRouter>);

    const resolutionSelect = await screen.findByRole('combobox', { name: '输出清晰度' });
    await waitFor(() => expect(screen.getByRole('combobox', { name: '生图模型' })).toHaveValue('gpt-image-2.5'));
    expect(resolutionSelect).toHaveValue('');
    expect(resolutionSelect).toBeDisabled();
    expect(within(resolutionSelect).getAllByRole('option').map(o => (o as HTMLOptionElement).value)).toEqual(['']);

    // Upload a quick local image into extras via paste so generate button unlocks
    const file = new File(['img'], 'cup.png', { type: 'image/png' });
    const pasteEvent = new Event('paste', { bubbles: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: { items: [{ type: 'image/png', getAsFile: () => file }] },
    });
    const readerResult = 'data:image/png;base64,iVBORw0KGgo=';
    const origFileReader = globalThis.FileReader;
    class MockFileReader {
      result: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.result = readerResult;
        this.onload?.();
      }
    }
    vi.stubGlobal('FileReader', MockFileReader);
    try {
      mocks.generate
        .mockResolvedValueOnce({ id: 'gen-md-1', imageUrl: '', duration: 0, pending: true })
        .mockResolvedValueOnce({ id: 'gen-md-2', imageUrl: '', duration: 0, pending: true });
      act(() => { window.dispatchEvent(pasteEvent); });
      const generateBtn = await screen.findByRole('button', { name: /开始生成模特图/ });
      await waitFor(() => expect(generateBtn).toBeEnabled());
      fireEvent.click(generateBtn);
      await waitFor(() => expect(mocks.generate).toHaveBeenCalledOnce());
      expect(mocks.generate.mock.calls[0][0]).not.toHaveProperty('resolution');

      // Switch to model with 1k/2k enabled -> select unlocks and sends chosen resolution
      fireEvent.change(screen.getByRole('combobox', { name: '生图模型' }), { target: { value: 'gemini-pro' } });
      await waitFor(() => expect(resolutionSelect).toBeEnabled());
      expect(within(resolutionSelect).getAllByRole('option').map(o => (o as HTMLOptionElement).value)).toEqual(['', '1k', '2k']);
      fireEvent.change(resolutionSelect, { target: { value: '2k' } });
      fireEvent.click(screen.getByRole('button', { name: /开始生成模特图/ }));
      await waitFor(() => expect(mocks.generate).toHaveBeenCalledTimes(2));
      expect(mocks.generate.mock.calls[1][0]).toMatchObject({ model: 'gemini-pro', resolution: '2k' });
    } finally {
      vi.stubGlobal('FileReader', origFileReader);
    }
  });
});

describe('P0-2 AgentImageGrid card structure and visible caption', () => {
  it('renders media inside .agent-image-media and places figcaption with Save and AssetActions outside it', async () => {
    mocks.providers.mockResolvedValue([
      { provider: 'p1', models: ['m1'], capabilities: { m1: { textToImage: true, imageToImage: true, strength: false } } },
    ]);

    const { container } = render(
      <MemoryRouter initialEntries={['/agent']}>
        <AgentImageGrid
          images={[
            { id: 'img-1', position: 1, status: 'completed', prompt: '白底主图', imageUrl: '/uploads/a.webp', thumbnailUrl: null, error: '', generationId: 'gen-1' },
          ]}
          onPreview={vi.fn()}
        />
      </MemoryRouter>,
    );

    const figure = container.querySelector('figure.agent-image')!;
    const media = figure.querySelector('.agent-image-media')!;
    const caption = figure.querySelector('figcaption.agent-image-caption')!;
    expect(media).toBeTruthy();
    expect(caption).toBeTruthy();
    expect(media.contains(caption)).toBe(false);
    expect(within(caption).getByRole('button', { name: '保存' })).toBeVisible();
    expect(within(caption).getByRole('button', { name: '压缩' })).toBeVisible();
    expect(within(media).getByRole('link', { name: '下载第 1 张图片' })).toHaveAttribute('download', 'assistant-img-1.webp');
  });
});

describe('P1 ProductImagePage model switching, ratio snapshot, and real dimensions', () => {
  it('clears customAspectRatio and clamps aspectRatio on model switch, snapshots pending ratio, and displays status dimensions', async () => {
    mocks.providers.mockResolvedValue([
      {
        provider: 'custom-gpt',
        label: 'GPT 中转',
        models: ['openai/gpt-image-2.5', 'dall-e-2'],
        capabilities: {
          'openai/gpt-image-2.5': { textToImage: true, imageToImage: true, strength: false },
          'dall-e-2': { textToImage: true, imageToImage: false, strength: false },
        },
        aspectRatios: {
          'openai/gpt-image-2.5': ['1:1', '4:5', '3:4', '2:3', '9:16', '4:3', '3:2', '16:9'],
          'dall-e-2': ['1:1'],
        },
      },
    ]);

    useGenerateStore.getState().createTask('Ratio switch & dims');
    useGenerateStore.getState().setParams({
      prompt: '极简陶瓷香薰瓶',
      provider: 'custom-gpt',
      model: 'openai/gpt-image-2.5',
      aspectRatio: '16:9',
      customAspectRatio: '21:9',
      count: 1,
    });

    render(<MemoryRouter initialEntries={['/workspace']}><ProductImagePage /></MemoryRouter>);

    await waitFor(() => expect(screen.getByRole('button', { name: '生成图片' })).toBeEnabled());
    // Vendor-prefixed openai/gpt-image-2.5 unlocks GPT quick presets
    expect(screen.getByRole('group', { name: 'GPT 电商快捷场景' })).toBeInTheDocument();
    // Quick pills show all 8 ratios including 3:2 and 16:9 (no .slice(0, 6) truncation)
    expect(within(screen.getByRole('group', { name: '快捷画幅选择' })).getByRole('button', { name: '16:9' })).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: '快捷画幅选择' })).getByRole('button', { name: '3:2' })).toBeInTheDocument();

    // Switching to dall-e-2 clears customAspectRatio, clamps aspectRatio to 1:1, and hides custom option
    fireEvent.change(screen.getByRole('combobox', { name: '模型与供应商' }), {
      target: { value: JSON.stringify(['custom-gpt', 'dall-e-2']) },
    });
    await waitFor(() => expect(useGenerateStore.getState().params.customAspectRatio).toBeUndefined());
    expect(useGenerateStore.getState().params.aspectRatio).toBe('1:1');
    const ratioSelect = screen.getByRole('combobox', { name: '画面比例' });
    expect(within(ratioSelect).queryByRole('option', { name: '自定义比例' })).toBeNull();

    // Switch back to openai/gpt-image-2.5, select 3:4, submit -> pending card snapshots 3:4
    fireEvent.change(screen.getByRole('combobox', { name: '模型与供应商' }), {
      target: { value: JSON.stringify(['custom-gpt', 'openai/gpt-image-2.5']) },
    });
    await waitFor(() => expect(within(screen.getByRole('combobox', { name: '画面比例' })).getByRole('option', { name: '3:4' })).toBeInTheDocument());
    fireEvent.change(screen.getByRole('combobox', { name: '画面比例' }), { target: { value: '3:4' } });

    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(useGenerateStore.getState().results[0]?.id).toBe('gen-101'));
    expect(useGenerateStore.getState().results[0]?.requestedRatio).toBe('3:4');

    // Changing sidebar ratio to 16:9 must NOT morph the pending card's aspectRatio
    fireEvent.change(screen.getByRole('combobox', { name: '画面比例' }), { target: { value: '16:9' } });
    const card = screen.getByRole('article', { name: '第 1 张结果' });
    const media = card.querySelector('.result-media') as HTMLElement;
    expect(media.style.aspectRatio).toBe('3 / 4');

    // Complete with dimensions + upscaled + cropped from /api/generate/status/:id
    mocks.status.mockResolvedValue({
      id: 'gen-101',
      status: 'completed',
      imageUrl: '/uploads/gen-101.webp',
      thumbnailUrl: '/uploads/thumb-101.webp',
      width: 1536,
      height: 2048,
      requestedWidth: 1536,
      requestedHeight: 2048,
      upscaled: true,
      cropped: true,
      padded: false,
      error: null,
      duration: 12_000,
      phase: 'download',
    });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });

    expect(await screen.findByText('1536×2048', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText('超清')).toBeInTheDocument();
    expect(screen.getByText('比例裁剪')).toBeInTheDocument();

    // Opening Lightbox shows the dimensions and uses .webp download extension
    fireEvent.click(screen.getByRole('button', { name: '放大查看第 1 张图片' }));
    const lightbox = await screen.findByRole('dialog', { name: '查看大图' });
    expect(within(lightbox).getByText(/1536×2048/)).toBeInTheDocument();
    expect(within(lightbox).getByRole('link', { name: '下载图片' })).toHaveAttribute('download', 'ai-gen-101.webp');
  });
});

describe('P1 AssetActions 4K handoff maxEdge options', () => {
  it('passes maxEdge Infinity for compress handoffs and 4096 for mask handoffs while preserving width/height', async () => {
    mocks.providers.mockResolvedValue([
      { provider: 'p1', models: ['m1'], capabilities: { m1: { textToImage: true, imageToImage: true, strength: false } } },
    ]);

    render(
      <MemoryRouter initialEntries={['/workspace']}>
        <AssetActions imageUrl="/uploads/4k-shot.png" prompt="4K 商品图" width={3840} height={2160} />
      </MemoryRouter>,
    );

    const compressBtn = await screen.findByRole('button', { name: '压缩' });
    fireEvent.click(compressBtn);
    await waitFor(() => expect(mocks.toReferenceDataUrl).toHaveBeenCalledWith('/uploads/4k-shot.png', { maxEdge: Infinity }));
    const compressDraft = takeAssetDraft('ratio-user', 'compress');
    expect(compressDraft).toMatchObject({ width: 3840, height: 2160 });

    const maskBtn = await screen.findByRole('button', { name: '继续改图' });
    fireEvent.click(maskBtn);
    await waitFor(() => expect(mocks.toReferenceDataUrl).toHaveBeenCalledWith('/uploads/4k-shot.png', { maxEdge: 4096 }));
  });
});
