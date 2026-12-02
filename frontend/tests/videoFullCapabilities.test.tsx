import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  list: vi.fn(),
  detail: vi.fn(),
  providers: vi.fn(),
  create: vi.fn(),
  uploadImage: vi.fn(),
  uploadSource: vi.fn(),
  directorScript: vi.fn(),
}));

vi.mock('../src/api', () => ({
  getVideoGenerations: api.list,
  getVideoGeneration: api.detail,
  getVideoModelProviders: api.providers,
  createVideoGeneration: api.create,
  uploadVideoImage: api.uploadImage,
  uploadVideoSource: api.uploadSource,
  deleteVideoGeneration: vi.fn(),
  providerModelLabel: (_provider: unknown, model: string) => model,
}));
vi.mock('../src/components/video/directorApi', () => ({
  requestVideoDirectorScript: api.directorScript,
}));
vi.mock('../src/components/agent/TeamSkillPicker', () => ({ TeamSkillPicker: () => null }));
vi.mock('../src/components/layout/PageToolbar', () => ({ PageToolbar: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));

import { VideoPage } from '../src/pages/VideoPage';
import { handOffAsset } from '../src/services/assetHandoff';
import { useUserStore } from '../src/store';

const geminiProvider = {
  provider: 'custom-gemini-omni-video',
  label: 'Gemini Omni 视频',
  apiProtocol: 'gemini-video',
  models: ['gemini-omni-1.2-flash'],
  capabilities: {
    'gemini-omni-1.2-flash': { textToImage: false, imageToImage: false, strength: false, textToVideo: true, imageToVideo: true, keyframes: true },
  },
};

const seedanceProvider = {
  provider: 'custom-seedance',
  label: '视频组',
  apiProtocol: 'openai-video',
  models: ['seedance-2.5-720p-pro'],
  capabilities: {
    'seedance-2.5-720p-pro': { textToImage: false, imageToImage: false, strength: false, textToVideo: true, imageToVideo: true, keyframes: true },
  },
};

const baseVideo = {
  id: 'vid-1',
  userId: 'u1',
  provider: 'custom-gemini-omni-video',
  model: 'gemini-omni-1.2-flash',
  prompt: 'Luxury perfume showcase',
  negativePrompt: '',
  mode: 'text' as const,
  sourceImageUrl: '',
  keyframeUrls: [],
  remoteTaskId: 'inter_abc123',
  remoteVideoId: 'inter_abc123',
  status: 'completed' as const,
  progress: 100,
  videoUrl: '/videos/vid-1.mp4?access_token=tok',
  storageDir: '.',
  error: null,
  width: 3840,
  height: 2160,
  numFrames: 121,
  frameRate: 24,
  numInferenceSteps: null,
  seed: null,
  completedAt: '2026-11-27T12:00:00Z',
  createdAt: '2026-11-27T12:00:00Z',
  updatedAt: '2026-11-27T12:00:00Z',
  acceptanceState: 'reconciled' as const,
};

beforeEach(() => {
  vi.resetAllMocks();
  api.list.mockResolvedValue({ items: [] });
  api.create.mockImplementation(async (payload: Record<string, unknown>) => ({
    ...baseVideo,
    id: `vid-${Math.random().toString(36).slice(2, 8)}`,
    status: 'in_progress',
    progress: 10,
    videoUrl: '',
    prompt: String(payload.prompt || ''),
  }));
});

afterEach(cleanup);

describe('VideoPage full capabilities', () => {
  it('exposes 4K tier, Enter-to-send, extend/edit modes, and multi-turn interaction chaining for Gemini Omni', async () => {
    api.providers.mockResolvedValue([geminiProvider]);
    api.list.mockResolvedValue({ items: [baseVideo] });

    await act(async () => {
      render(<MemoryRouter><VideoPage /></MemoryRouter>);
    });

    const tierGroup = screen.getByRole('group', { name: '清晰度档位' });
    const tier4k = within(tierGroup).getByRole('button', { name: /4K/ });
    expect(tier4k).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(tier4k);
      fireEvent.change(screen.getByRole('textbox', { name: /视频提示词/ }), { target: { value: '4K 商业香氛大片' } });
    });

    // Shift+Enter should NOT submit
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('textbox', { name: /视频提示词/ }), { key: 'Enter', shiftKey: true });
    });
    expect(api.create).not.toHaveBeenCalled();

    // Plain Enter submits directly
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('textbox', { name: /视频提示词/ }), { key: 'Enter' });
    });
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'custom-gemini-omni-video',
      model: 'gemini-omni-1.2-flash',
      resolution: '4k',
      width: 3840,
      height: 2160,
      prompt: '4K 商业香氛大片',
    }));

    // Select completed Gemini video and click 二次编辑 -> binds previousInteractionId
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Luxury perfume showcase/ }));
    });
    const preview = screen.getByLabelText('视频结果');
    expect(within(preview).getByRole('button', { name: '尾帧续拍' })).toBeInTheDocument();
    expect(within(preview).getByRole('button', { name: '视频续写' })).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(within(preview).getByRole('button', { name: '二次编辑' }));
    });
    expect(screen.getByText(/已关联上一轮 Gemini 任务/)).toBeInTheDocument();
  });

  it('unlocks native audio, cameraFixed, and ×2 concurrent batch generation for Seedance/Wan', async () => {
    api.providers.mockResolvedValue([seedanceProvider]);

    await act(async () => {
      render(<MemoryRouter><VideoPage /></MemoryRouter>);
    });

    const audioSwitch = screen.getByRole('switch', { name: '原生环境音与配乐' });
    const cameraSwitch = screen.getByRole('switch', { name: '锁定机位' });
    expect(audioSwitch).toHaveAttribute('aria-checked', 'true');
    expect(cameraSwitch).toHaveAttribute('aria-checked', 'false');

    await act(async () => {
      fireEvent.click(cameraSwitch);
      fireEvent.click(screen.getByRole('button', { name: '×2' }));
      fireEvent.change(screen.getByRole('textbox', { name: /视频提示词/ }), { target: { value: '固定机位棚拍' } });
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '并发生成 2 条视频' }));
    });

    expect(api.create).toHaveBeenCalledTimes(2);
    expect(api.create).toHaveBeenNthCalledWith(1, expect.objectContaining({
      provider: 'custom-seedance',
      generateAudio: true,
      cameraFixed: true,
    }));
    expect(api.create.mock.calls[0][0].requestKey).not.toBe(api.create.mock.calls[1][0].requestKey);
  });

  it('expands short ideas via AI Video Director and accepts multi-image first_last handoff', async () => {
    api.providers.mockResolvedValue([geminiProvider]);
    api.uploadImage
      .mockResolvedValueOnce({ url: '/videos/sources/frame-1.png?access_token=t1' })
      .mockResolvedValueOnce({ url: '/videos/sources/frame-2.png?access_token=t2' });
    api.directorScript.mockResolvedValue({
      prompt: '微距推近黑曜石礼盒并缓缓开启，金色流光伴随细腻钟鸣声扩散，无水印',
      negativePrompt: '模糊、抖动、文字水印',
      cameraSummary: '微距缓推 · 浅景深轮廓光',
      soundDesign: '礼盒开启声 + 空灵钟鸣',
      suggestedDuration: 8,
    });

    useUserStore.setState({ userId: 'u-director', token: 'tok-director' });
    handOffAsset('u-director', 'video', {
      imageDataUrl: 'data:image/png;base64,AAA=',
      imageDataUrls: ['data:image/png;base64,AAA=', 'data:image/png;base64,BBB='],
      videoMode: 'first_last',
      prompt: '礼盒打开露出金色香水',
      width: 1920,
      height: 1080,
    });

    await act(async () => {
      render(<MemoryRouter><VideoPage /></MemoryRouter>);
    });

    // Multi-image handoff automatically switches mode to 首尾帧 (first_last) and uploads both frames
    expect(api.uploadImage).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: '首尾帧' })).toHaveAttribute('aria-pressed', 'true');

    // Click AI 分镜导演
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /AI 分镜导演/ }));
    });

    expect(api.directorScript).toHaveBeenCalledWith(expect.objectContaining({
      idea: '礼盒打开露出金色香水',
      mode: 'first_last',
      model: 'gemini-omni-1.2-flash',
      referenceImageUrl: '/videos/sources/frame-1.png?access_token=t1',
    }));
    expect(screen.getByRole('textbox', { name: /视频提示词/ })).toHaveValue(
      '微距推近黑曜石礼盒并缓缓开启，金色流光伴随细腻钟鸣声扩散，无水印',
    );
    expect(screen.getByText(/微距缓推 · 浅景深轮廓光/)).toBeInTheDocument();
    expect(screen.getByText(/礼盒开启声 \+ 空灵钟鸣/)).toBeInTheDocument();
  });

  it('clamps extended ratios like 21:9 when switching from OpenAI video to an Agnes model without extended ratio support', async () => {
    const agnesProvider = {
      provider: 'custom-agnes',
      label: 'Agnes 开源视频',
      apiProtocol: 'agnes-video',
      models: ['wan-2.1-t2v'],
      capabilities: {
        'wan-2.1-t2v': { textToImage: false, imageToImage: false, strength: false, textToVideo: true, imageToVideo: true, keyframes: true },
      },
    };
    api.providers.mockResolvedValue([seedanceProvider, agnesProvider]);

    await act(async () => {
      render(<MemoryRouter><VideoPage /></MemoryRouter>);
    });

    // Enable extended ratios on Seedance and pick 21:9
    const sizeGroup = screen.getByRole('group', { name: '画面尺寸' });
    fireEvent.click(screen.getByRole('button', { name: '展开 21:9 / 5:2 / 2:3' }));
    fireEvent.click(within(sizeGroup).getByRole('button', { name: /^21:9/ }));
    expect(within(sizeGroup).getByRole('button', { name: /^21:9/ })).toHaveAttribute('aria-pressed', 'true');

    // Switch to Agnes provider -> 21:9 is clamped back to 16:9 and extended ratios are hidden
    fireEvent.change(screen.getByRole('combobox', { name: '供应商' }), { target: { value: 'custom-agnes' } });
    expect(within(sizeGroup).queryByRole('button', { name: /^21:9/ })).toBeNull();
    expect(within(sizeGroup).getByRole('button', { name: /^16:9/ })).toHaveAttribute('aria-pressed', 'true');

    await act(async () => {
      fireEvent.change(screen.getByRole('textbox', { name: /视频提示词/ }), { target: { value: '镜头平移测试' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '生成视频' }));
    });
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'custom-agnes',
      model: 'wan-2.1-t2v',
      aspectRatio: '16:9',
    }));
  });
});
