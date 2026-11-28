import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  getImageModelProviders: vi.fn(),
  getVideoModelProviders: vi.fn(),
  getTasks: vi.fn(),
}));

vi.mock('../src/api', async () => {
  const actual = await vi.importActual<typeof import('../src/api')>('../src/api');
  return {
    ...actual,
    getImageModelProviders: apiMocks.getImageModelProviders,
    getVideoModelProviders: apiMocks.getVideoModelProviders,
  };
});

vi.mock('../src/api/tasks', async () => {
  const actual = await vi.importActual<typeof import('../src/api/tasks')>('../src/api/tasks');
  return {
    ...actual,
    getTasks: apiMocks.getTasks,
  };
});

vi.mock('../src/services/referenceImages', () => ({
  toReferenceDataUrl: vi.fn(async (url: string) => `data:image/png;base64,MOCK_${btoa(url).slice(0, 12)}`),
}));

import { useUserStore } from '../src/store';
import { TaskDrawer } from '../src/features/tasks/TaskDrawer';
import { AssetActions } from '../src/components/workspace/AssetActions';
import { AgentMessageList } from '../src/components/agent/AgentMessageList';
import { ImageCompressPage } from '../src/pages/ImageCompressPage';
import { CatalogStatusAlert, formatCatalogError } from '../src/components/common/CatalogStatusAlert';
import { takeAssetDraft } from '../src/services/assetHandoff';

function RouteProbe() {
  const location = useLocation();
  return <div data-testid="route-probe">{location.pathname + location.search}</div>;
}

describe('Full-Stack Studio Closure & Cross-Module Links', () => {
  beforeEach(() => {
    localStorage.clear();
    useUserStore.setState({
      userId: 'closure-user',
      token: 'closure-token',
      permissions: {
        canUseWorkspace: true,
        canUseAgent: true,
        canUseCanvas: true,
        canManagePrompts: false,
        canAccessAdmin: false,
      } as never,
    });
    apiMocks.getImageModelProviders.mockResolvedValue([
      {
        provider: 'custom_gemini_native',
        label: 'Gemini Native',
        apiProtocol: 'gemini',
        models: ['gemini-3.1-flash-image-preview'],
        capabilities: { 'gemini-3.1-flash-image-preview': { imageToImage: true } },
      },
      {
        provider: 'custom_gpt_image',
        label: 'GPT Image',
        models: ['gpt-image-2.5'],
        capabilities: { 'gpt-image-2.5': { imageToImage: true } },
      },
    ]);
    apiMocks.getVideoModelProviders.mockResolvedValue([
      {
        provider: 'custom_gemini_omni',
        label: 'Gemini Omni',
        models: ['gemini-omni-1.1-flash'],
        capabilities: { 'gemini-omni-1.1-flash': { imageToVideo: true } },
      },
    ]);
  });

  afterEach(() => {
    cleanup();
  });

  it('deep-links Gemini Studio tasks from TaskDrawer directly to ?session=<id>', async () => {
    apiMocks.getTasks.mockResolvedValue({
      items: [
        {
          id: 'gs-gen-1',
          kind: 'image',
          status: 'completed',
          rawStatus: 'completed',
          phase: null,
          createdAt: '2026-11-28T09:00:00.000Z',
          updatedAt: '2026-11-28T09:01:00.000Z',
          completedAt: '2026-11-28T09:01:00.000Z',
          revision: 2,
          attempt: 1,
          partial: false,
          errorCode: null,
          childTaskIds: [],
          cancel: { allowed: false, reason: null },
          safeParams: {
            prompt: '黑金奢品香水 4K 广告大片',
            model: 'gemini-3.1-flash-image-preview',
            mode: 'img2img',
            width: 4096,
            height: 4096,
          },
          sourceRef: {
            page: '/gemini-studio',
            sessionId: 'gs-sess-99',
            messageId: 'gs-turn-3',
          },
        },
      ],
      nextCursor: null,
      hasMore: false,
    });

    const onClose = vi.fn();
    render(
      <MemoryRouter initialEntries={['/workspace']}>
        <TaskDrawer open onClose={onClose} />
        <Routes>
          <Route path="*" element={<RouteProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    const openBtn = await screen.findByRole('button', { name: /回到原位置/ });
    fireEvent.click(openBtn);

    expect(screen.getByTestId('route-probe')).toHaveTextContent('/gemini-studio?session=gs-sess-99');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('auto-tags preferredGeminiRole=character when handing off from /model-design and supports compress handoff', async () => {
    render(
      <MemoryRouter initialEntries={['/model-design']}>
        <Routes>
          <Route
            path="/model-design"
            element={
              <AssetActions
                imageUrl="https://cdn.example.com/model-look.png"
                prompt="高级羊绒大衣棚拍模特"
                width={1536}
                height={2048}
              />
            }
          />
          <Route path="*" element={<RouteProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    const geminiBtn = await screen.findByRole('button', { name: '送 Gemini' });
    fireEvent.click(geminiBtn);

    await waitFor(() => {
      expect(screen.getByTestId('route-probe')).toHaveTextContent('/gemini-studio');
    });

    const draft = takeAssetDraft('closure-user', 'gemini-studio');
    expect(draft?.preferredGeminiRole).toBe('character');
    expect(draft?.prompt).toBe('高级羊绒大衣棚拍模特');
  });

  it('hands off AI Agent reply storyboard and generated image directly to Video Studio', async () => {
    render(
      <MemoryRouter initialEntries={['/agent']}>
        <Routes>
          <Route
            path="/agent"
            element={
              <AgentMessageList
                loading={false}
                modelsMissing={false}
                onOpenFiles={() => undefined}
                onRecover={() => undefined}
                messages={[
                  {
                    id: 'msg-assist-1',
                    sessionId: 'sess-1',
                    role: 'assistant',
                    content: '微距镜头推进黑金香水瓶身，金箔悬浮缓缓旋转，6 秒柔光商业大片。',
                    status: 'completed',
                    createdAt: '2026-11-28T09:10:00.000Z',
                    images: [
                      {
                        id: 'img-1',
                        status: 'completed',
                        imageUrl: 'https://cdn.example.com/perfume-keyframe.png',
                        thumbnailUrl: 'https://cdn.example.com/perfume-keyframe.png',
                        prompt: 'perfume keyframe',
                      } as never,
                    ],
                  } as never,
                ]}
              />
            }
          />
          <Route path="*" element={<RouteProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    const sendToVideoBtn = screen.getByRole('button', { name: '转入视频导播台' });
    fireEvent.click(sendToVideoBtn);

    await waitFor(() => {
      expect(screen.getByTestId('route-probe')).toHaveTextContent('/video');
    });

    const videoDraft = takeAssetDraft('closure-user', 'video');
    expect(videoDraft?.videoMode).toBe('image');
    expect(videoDraft?.prompt).toContain('微距镜头推进黑金香水瓶身');
    expect(videoDraft?.imageDataUrl).toContain('data:image/png;base64,MOCK_');
  });

  it('renders 1-click e-commerce compression spec presets on ImageCompressPage', () => {
    render(
      <MemoryRouter initialEntries={['/image-compress']}>
        <ImageCompressPage />
      </MemoryRouter>,
    );

    const tbPreset = screen.getByRole('button', { name: /淘宝\/天猫主图/ });
    expect(tbPreset).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /京东\/拼多多高清/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /独立站极速 WebP/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /4K 原尺寸瘦身/ })).toBeInTheDocument();

    fireEvent.click(tbPreset);
    expect(screen.getByLabelText('输出格式')).toHaveValue('image/jpeg');
    expect(screen.getByLabelText('最长边')).toHaveValue('800');
  });

  it('distinguishes API catalog errors from empty configurations with endpoint, capability, retry, and admin link', () => {
    const onRetry = vi.fn();
    const detail = formatCatalogError({
      response: { status: 500, data: { error: 'Stored image presets are invalid' } },
    });
    expect(detail).toBe('HTTP 500：Stored image presets are invalid');

    const { rerender } = render(
      <MemoryRouter initialEntries={['/workspace']}>
        <CatalogStatusAlert
          kind="error"
          endpoint="GET /api/config/providers/image"
          capability="图片生成"
          detail={detail}
          onRetry={onRetry}
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('图片生成目录加载失败');
    expect(screen.getByRole('alert')).toHaveTextContent('GET /api/config/providers/image');
    expect(screen.getByRole('alert')).toHaveTextContent('HTTP 500：Stored image presets are invalid');
    expect(screen.getByRole('link', { name: /前往管理后台检查配置/ })).toHaveAttribute('href', '/admin');
    fireEvent.click(screen.getByRole('button', { name: /重新加载/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <MemoryRouter initialEntries={['/video']}>
        <CatalogStatusAlert
          kind="empty"
          endpoint="GET /api/config/providers/video"
          capability="AI 视频生成"
          detail="视频渠道接口正常，但管理后台尚未启用任何视频供应商或模型。"
          onRetry={onRetry}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('暂无可用的AI 视频生成模型');
    expect(screen.getByRole('status')).toHaveTextContent('GET /api/config/providers/video');
  });
});
