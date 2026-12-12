import type * as ActualApi from '../src/api';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isGifImageModel } from '../src/modules/catalog/api';
import { formatGptPresetBadge, GPT_ECOMMERCE_PRESETS, resolveGptPresetQuality } from '../src/components/workspace/gptPresets';
import { failureHintForResult, ResultCard } from '../src/components/workspace/ResultCard';
import { isAcceptedReferenceType } from '../src/services/referenceImages';
import { downloadWorkspaceSelection } from '../src/hooks/useWorkspaceBatchActions';
import { useGenerateStore, useUserStore } from '../src/store';

const mocks = vi.hoisted(() => ({
  providers: vi.fn(),
  config: vi.fn(),
  skills: vi.fn(),
  generate: vi.fn(),
  status: vi.fn(),
  profile: vi.fn(),
  lookup: vi.fn(),
  upload: vi.fn(),
  promptOptions: vi.fn(),
  viewed: vi.fn(),
}));

vi.mock('../src/api', async original => ({
  ...(await original<typeof ActualApi>()),
  getImageModelProviders: mocks.providers,
  getPublicSiteConfig: mocks.config,
  getAgentSkills: mocks.skills,
  generate: mocks.generate,
  getGenerateStatus: mocks.status,
  getCurrentUser: mocks.profile,
  getGenerationByIdempotencyKey: mocks.lookup,
  uploadWorkspaceReference: mocks.upload,
  getPromptOptions: mocks.promptOptions,
  reportGenerationViewed: mocks.viewed,
}));

vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

import { ProductImagePage } from '../src/pages/ProductImagePage';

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
  useUserStore.getState().setAuth('studio-token', 'studio-user');
  useUserStore.getState().applyProfile('studio-token', { id: 'studio-user', username: 'studio-user', permissions });
  sessionStorage.setItem('ai-draw-hello-seen:studio-user', '1');
  mocks.profile.mockResolvedValue({ id: 'studio-user', username: 'studio-user', permissions });
  mocks.config.mockResolvedValue({});
  mocks.skills.mockResolvedValue([]);
  mocks.promptOptions.mockResolvedValue({ scenes: {}, categories: {}, styles: {}, productUnderstanding: { enabled: false, available: false } });
  mocks.upload.mockResolvedValue({ id: 'ref-gif' });
  mocks.generate.mockResolvedValue({ id: 'gen-c2a-1', imageUrl: '', duration: 0, pending: true });
  mocks.status.mockResolvedValue({ id: 'gen-c2a-1', status: 'running', imageUrl: null, error: null, duration: 0 });
  mocks.viewed.mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUserStore.getState().logout();
});

describe('ChatGPT2API v3.2.11 Studio integration & UX', () => {
  it('detects GIF capability from provider.gifModels with gpt-image-2.6 fallback and accepts image/gif references', () => {
    expect(isGifImageModel(undefined, 'gpt-image-2.6')).toBe(true);
    expect(isGifImageModel(undefined, 'openai/gpt-image-2.6-sunburst')).toBe(true);
    expect(isGifImageModel(undefined, 'codex-gpt-image-2')).toBe(false);
    expect(isGifImageModel({ gifModels: ['custom-gif-v1'] }, 'custom-gif-v1')).toBe(true);
    expect(isGifImageModel({ gifModels: [] }, 'gpt-image-2.6')).toBe(false);
    expect(isAcceptedReferenceType('image/gif')).toBe(true);
  });

  it('falls back preset quality from xhigh to high on Codex 4-tier models and updates preset badges', () => {
    const cutout = GPT_ECOMMERCE_PRESETS.find(item => item.id === 'transparent-cutout')!;
    const multiRef = GPT_ECOMMERCE_PRESETS.find(item => item.id === 'multi-ref-fusion')!;
    expect(resolveGptPresetQuality(cutout, ['auto', 'low', 'medium', 'high'])).toBe('high');
    expect(
      formatGptPresetBadge(cutout, {
        availableRatios: ['1:1', '3:4'],
        availableQualities: ['auto', 'low', 'medium', 'high'],
        maxReferenceImages: 10,
      }),
    ).toBe('透明 PNG · high');
    expect(
      formatGptPresetBadge(multiRef, {
        availableRatios: ['1:1', '2:3'],
        availableQualities: ['auto', 'low', 'medium', 'high'],
        maxReferenceImages: 10,
      }),
    ).toBe('10 图 · 高保真');
  });

  it('clamps GPT/Codex batch count to 1..4, caps reference images at 10, and applies high fallback on Codex presets', async () => {
    mocks.providers.mockResolvedValue([
      {
        provider: 'custom-chatgpt2api',
        label: 'ChatGPT2API',
        apiProtocol: 'openai-images',
        models: ['plus-codex-gpt-image-2'],
        aspectRatios: { 'plus-codex-gpt-image-2': ['1:1', '3:4', '16:9'] },
        capabilities: { 'plus-codex-gpt-image-2': { textToImage: true, imageToImage: true, strength: true, maskEditing: true } },
      },
    ]);

    useGenerateStore.getState().createTask('Codex clamp test');
    useGenerateStore.getState().setParams({
      prompt: '磨砂玻璃精华瓶商业主图',
      provider: 'custom-chatgpt2api',
      model: 'plus-codex-gpt-image-2',
      aspectRatio: '1:1',
      count: 8,
    });

    render(
      <MemoryRouter initialEntries={['/workspace']}>
        <ProductImagePage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: '生成图片' })).toBeEnabled());
    await waitFor(() => expect(useGenerateStore.getState().params.count).toBe(4));

    const countSelect = screen.getByRole('combobox', { name: '数量' });
    expect(within(countSelect).getAllByRole('option').map(o => (o as HTMLOptionElement).value)).toEqual(['1', '2', '3', '4']);
    expect(screen.getByText('10 图融合')).toBeInTheDocument();
    expect(screen.getByText('1–4 张并发')).toBeInTheDocument();

    const strip = screen.getByRole('group', { name: 'GPT 电商快捷场景' });
    fireEvent.click(within(strip).getByRole('button', { name: /透明底免抠素材/ }));
    expect(useGenerateStore.getState().params.outputQuality).toBe('high');
  });

  it('prefers publicError, delays slow-task notice to 180s, and renders structured failure hints + .gif download extensions', async () => {
    mocks.providers.mockResolvedValue([
      {
        provider: 'custom-chatgpt2api',
        label: 'ChatGPT2API',
        apiProtocol: 'openai-images',
        models: ['gpt-image-2.6'],
        gifModels: ['gpt-image-2.6'],
        aspectRatios: { 'gpt-image-2.6': ['1:1'] },
        capabilities: { 'gpt-image-2.6': { textToImage: true, imageToImage: true, strength: true, maskEditing: true } },
      },
    ]);

    const nowSpy = vi.spyOn(Date, 'now');
    let fakeNow = 1_700_000_000_000;
    nowSpy.mockImplementation(() => fakeNow);

    useGenerateStore.getState().createTask('Error & GIF UX');
    useGenerateStore.getState().setParams({
      prompt: '旋转展示的潮玩盲盒动图',
      provider: 'custom-chatgpt2api',
      model: 'gpt-image-2.6',
      aspectRatio: '1:1',
      count: 1,
    });

    render(
      <MemoryRouter initialEntries={['/workspace']}>
        <ProductImagePage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: '生成图片' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(useGenerateStore.getState().results[0]?.id).toBe('gen-c2a-1'));

    // At 150s (< 180s), slow-task warning must NOT appear
    fakeNow += 150_000;
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(mocks.status).toHaveBeenCalled());
    expect(useGenerateStore.getState().results[0]?.error).toBeUndefined();

    // At 185s (> 180s), slow-task warning appears
    fakeNow += 35_000;
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(useGenerateStore.getState().results[0]?.error).toContain('本次生成耗时较长'));

    // Structured failure prefers publicError and renders upstream_account_unavailable hint
    mocks.status.mockResolvedValue({
      id: 'gen-c2a-1',
      status: 'failed',
      imageUrl: null,
      error: 'raw 503 upstream error',
      publicError: '当前生图通道账号池繁忙，暂无可用账号，请稍后重试。',
      failureCode: 'upstream_account_unavailable',
      retryable: true,
      duration: 18_000,
    });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });

    expect(await screen.findByText('当前生图通道账号池繁忙，暂无可用账号，请稍后重试。')).toBeInTheDocument();
    expect(screen.getByText(/建议将并发张数调至 1–2 张/)).toBeInTheDocument();
    expect(useGenerateStore.getState().results[0]).toMatchObject({
      failureCode: 'upstream_account_unavailable',
      retryable: true,
    });

    // Verify all 4 required structured failure hints
    expect(failureHintForResult({ failureCode: 'upstream_account_unavailable' })).toMatch(/账号池当前繁忙/);
    expect(failureHintForResult({ failureCode: 'upstream_quota_exceeded' })).toMatch(/额度已用尽/);
    expect(failureHintForResult({ failureCode: 'content_policy_violation' })).toMatch(/内容审核拦截/);
    expect(failureHintForResult({ failureCode: 'text_review_only' })).toMatch(/仅返回了文字/);

    // Verify single-item .gif download preserves .gif extension
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const appendSpy = vi.spyOn(document.body, 'appendChild');
    await downloadWorkspaceSelection(
      [{ id: 'gif-1', status: 'completed', imageUrl: '/uploads/anim.gif?token=abc' }],
      new Set(['gif-1']),
    );
    const anchor = appendSpy.mock.calls.find(([node]) => node instanceof HTMLAnchorElement)?.[0] as HTMLAnchorElement;
    expect(anchor.download).toBe('ai-1-gif-1.gif');
    clickSpy.mockRestore();
    nowSpy.mockRestore();
  });

  it('renders distinct hints on ResultCard for quota, policy, and text-only failures', () => {
    const noop = () => undefined;
    const { rerender } = render(
      <MemoryRouter>
        <ResultCard
          result={{ id: 'r1', imageUrl: '', status: 'failed', error: '配额耗尽', failureCode: 'upstream_quota_exceeded', retryable: false }}
          index={0}
          selected={false}
          onToggleSelect={noop}
          comparing={false}
          onToggleCompare={noop}
          keeping={false}
          onKeep={noop}
          onDownload={noop}
          onPreview={noop}
          onVisible={noop}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/额度已用尽/)).toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <ResultCard
          result={{ id: 'r2', imageUrl: '', status: 'failed', error: '审核拒绝', failureCode: 'content_policy_violation', retryable: false }}
          index={0}
          selected={false}
          onToggleSelect={noop}
          comparing={false}
          onToggleCompare={noop}
          keeping={false}
          onKeep={noop}
          onDownload={noop}
          onPreview={noop}
          onVisible={noop}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/内容审核拦截/)).toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <ResultCard
          result={{ id: 'r3', imageUrl: '', status: 'failed', error: '仅返回说明', failureCode: 'text_review_only', retryable: false }}
          index={0}
          selected={false}
          onToggleSelect={noop}
          comparing={false}
          onToggleCompare={noop}
          keeping={false}
          onKeep={noop}
          onDownload={noop}
          onPreview={noop}
          onVisible={noop}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(/仅返回了文字/)).toBeInTheDocument();
  });
});
