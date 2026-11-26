import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), providers: vi.fn(), create: vi.fn() }));
vi.mock('../src/api', () => ({
  getVideoGenerations: api.list, getVideoGeneration: api.detail, getVideoModelProviders: api.providers,
  createVideoGeneration: api.create, providerModelLabel: (_provider: unknown, model: string) => model,
  uploadVideoImage: vi.fn(), uploadVideoSource: vi.fn(), deleteVideoGeneration: vi.fn(),
}));
vi.mock('../src/components/agent/TeamSkillPicker', () => ({ TeamSkillPicker: () => null }));
vi.mock('../src/components/layout/PageToolbar', () => ({ PageToolbar: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));
import { VideoPage } from '../src/pages/VideoPage';

const queued = {
  id: 'video-one', prompt: 'Existing video', status: 'queued', progress: 0,
  model: 'model', provider: 'provider', width: 1152, height: 768, numFrames: 121,
  createdAt: '2026-01-01T00:00:00Z', videoUrl: null,
};
const completed = { ...queued, status: 'completed', progress: 100, videoUrl: '/videos/video-one.mp4' };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  api.providers.mockResolvedValue([]);
  api.list.mockResolvedValue({ items: [queued] });
  api.detail.mockResolvedValue(queued);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
async function mount() { await act(async () => { render(<VideoPage />); }); }

describe('video status polling', () => {
  it('shows measured dimensions separately and never carries them into another task', async () => {
    api.list.mockResolvedValue({ items: [completed, { ...completed, id: 'other', prompt: 'Other video', videoUrl: '/videos/other.mp4' }] });
    await mount();
    const player = document.querySelector('video')!;
    Object.defineProperties(player, { videoWidth: { value: 480 }, videoHeight: { value: 480 }, duration: { value: 3.04 } });
    fireEvent.loadedMetadata(player);
    expect(screen.getByText('请求尺寸 1152 × 768')).toBeInTheDocument();
    expect(screen.getByText('实际输出 480 × 480')).toBeInTheDocument();
    expect(screen.getByText('实际时长 3.04 秒')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Other video/ }));
    expect(screen.queryByText('实际输出 480 × 480')).not.toBeInTheDocument();
  });
  it('defaults new video submissions to 16:9 without changing existing task dimensions', async () => {
    api.providers.mockResolvedValue([{ provider: 'provider', label: 'Provider', models: ['model'], capabilities: { model: { textToVideo: true } } }]);
    api.create.mockResolvedValue({ ...queued, id: 'new-wide-video', width: 1152, height: 648 });
    await mount();
    expect(screen.getByRole('button', { name: '16:9 1152 x 648' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '3:2 1152 x 768' })).toHaveAttribute('aria-pressed', 'false');
    await act(async () => {
      fireEvent.change(screen.getByRole('textbox', { name: /视频提示词/ }), { target: { value: 'Wide landscape video' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成视频' })); });
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ width: 1152, height: 648 }));
    expect(queued).toMatchObject({ width: 1152, height: 768 });
  });

  it('preserves a manually selected portrait ratio instead of forcing the default', async () => {
    api.providers.mockResolvedValue([{ provider: 'provider', label: 'Provider', models: ['model'], capabilities: { model: { textToVideo: true } } }]);
    api.create.mockResolvedValue({ ...queued, id: 'new-portrait-video', width: 648, height: 1152 });
    await mount();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '9:16 648 x 1152' }));
      fireEvent.change(screen.getByRole('textbox', { name: /视频提示词/ }), { target: { value: 'Portrait video' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成视频' })); });
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ width: 648, height: 1152 }));
    expect(screen.getByRole('button', { name: '9:16 648 x 1152' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('switches cleanly between 480p and 720p while keeping the selected aspect ratio', async () => {
    api.providers.mockResolvedValue([{ provider: 'provider', label: 'Provider', models: ['model'], capabilities: { model: { textToVideo: true } } }]);
    api.create.mockResolvedValue({ ...queued, id: 'new-480p-video', width: 360, height: 640 });
    await mount();
    const tierGroup = screen.getByRole('group', { name: '清晰度档位' });
    expect(within(tierGroup).getByRole('button', { name: /720p/ })).toHaveAttribute('aria-pressed', 'true');
    expect(within(tierGroup).getByRole('button', { name: /480p/ })).toHaveAttribute('aria-pressed', 'false');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '9:16 648 x 1152' }));
      fireEvent.click(within(tierGroup).getByRole('button', { name: /480p/ }));
    });
    expect(within(tierGroup).getByRole('button', { name: /480p/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '9:16 360 x 640' })).toHaveAttribute('aria-pressed', 'true');

    await act(async () => {
      fireEvent.change(screen.getByRole('textbox', { name: /视频提示词/ }), { target: { value: 'SD portrait video' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成视频' })); });
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ width: 360, height: 640 }));

    await act(async () => {
      fireEvent.click(within(tierGroup).getByRole('button', { name: /720p/ }));
    });
    expect(screen.getByRole('button', { name: '9:16 648 x 1152' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('waits for a slow status request before starting the next poll', async () => {
    const first = deferred<typeof queued>();
    api.detail.mockReturnValueOnce(first.promise);
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(api.detail).toHaveBeenCalledTimes(1);
    await act(async () => { first.resolve({ ...queued, status: 'in_progress', progress: 25 }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(api.detail).toHaveBeenCalledTimes(2);
  });

  it('does not replace a completed refresh result with a late queued poll', async () => {
    const oldPoll = deferred<typeof queued>();
    api.detail.mockReturnValueOnce(oldPoll.promise);
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    api.list.mockResolvedValueOnce({ items: [completed] });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '刷新视频任务' })); });
    expect(screen.getByRole('link', { name: '下载视频' })).toHaveAttribute('href', completed.videoUrl);
    await act(async () => { oldPoll.resolve(queued); });
    expect(screen.getByRole('link', { name: '下载视频' })).toHaveAttribute('href', completed.videoUrl);
    expect(screen.queryByText('排队中')).not.toBeInTheDocument();
  });

  it('keeps confirmed progress when a later upstream read reports an older queued state', async () => {
    api.list.mockResolvedValueOnce({ items: [{ ...queued, status: 'in_progress', progress: 60 }] });
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText('60%')).toBeInTheDocument();
    expect(screen.queryByText('排队中')).not.toBeInTheDocument();
  });

  it('does not hide a just-created task behind an older list refresh', async () => {
    api.providers.mockResolvedValue([{ provider: 'provider', label: 'Provider', models: ['model'], capabilities: { model: { textToVideo: true } } }]);
    await mount();
    const oldList = deferred<{ items: typeof queued[] }>();
    api.list.mockReturnValueOnce(oldList.promise);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '刷新视频任务' })); });
    const created = { ...queued, id: 'new-video', prompt: 'New request' };
    api.create.mockResolvedValue(created);
    await act(async () => {
      fireEvent.change(screen.getByRole('textbox', { name: /视频提示词/ }), { target: { value: 'New request' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成视频' })); });
    expect(screen.getByRole('button', { name: /New request/ })).toBeInTheDocument();
    await act(async () => { oldList.resolve({ items: [queued] }); });
    expect(screen.getByRole('button', { name: /New request/ })).toBeInTheDocument();
  });

  it('does not overwrite an explicit refresh when the initial page response arrives later', async () => {
    const providers = deferred<unknown[]>();
    api.providers.mockReturnValue(providers.promise);
    await mount();
    api.list.mockResolvedValueOnce({ items: [completed] });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '刷新视频任务' })); });
    expect(screen.getByRole('link', { name: '下载视频' })).toHaveAttribute('href', completed.videoUrl);
    await act(async () => { providers.resolve([]); });
    expect(screen.getByRole('link', { name: '下载视频' })).toHaveAttribute('href', completed.videoUrl);
  });

  it('stops polling when the page is unmounted and discards its pending result', async () => {
    const oldPoll = deferred<typeof queued>();
    api.detail.mockReturnValueOnce(oldPoll.promise);
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    cleanup();
    await act(async () => { oldPoll.resolve(completed); await vi.advanceTimersByTimeAsync(20_000); });
    expect(api.detail).toHaveBeenCalledTimes(1);
  });
});
