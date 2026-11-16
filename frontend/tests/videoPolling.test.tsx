import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), providers: vi.fn(), create: vi.fn() }));
vi.mock('../src/api', () => ({
  getVideoGenerations: api.list, getVideoGeneration: api.detail, getVideoModelProviders: api.providers,
  createVideoGeneration: api.create, providerModelLabel: (_provider: unknown, model: string) => model,
  uploadVideoImage: vi.fn(),
}));
vi.mock('../src/components/agent/TeamSkillPicker', () => ({ TeamSkillPicker: () => null }));
vi.mock('../src/components/layout/PageToolbar', () => ({ PageToolbar: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('react-hot-toast', () => ({ default: { error: vi.fn(), success: vi.fn() } }));
import { VideoPage } from '../src/pages/VideoPage';

const provider = { provider: 'provider', label: 'Provider', models: ['model'], capabilities: { model: { textToVideo: true } }, videoOptions: { model: { kind: 'agnes', sizes: [
  { label: '16:9', width: 1152, height: 648, aspectRatio: '16:9' },
  { label: '3:2', width: 1152, height: 768, aspectRatio: '3:2' },
  { label: '9:16', width: 648, height: 1152, aspectRatio: '9:16' },
] } } };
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
  const grokSizes = [
    {label:'16:9 · 720p',width:1280,height:720,aspectRatio:'16:9',resolution:'720p'},
    {label:'9:16 · 720p',width:720,height:1280,aspectRatio:'9:16',resolution:'720p'},
    {label:'1:1 · 720p',width:720,height:720,aspectRatio:'1:1',resolution:'720p'},
    {label:'16:9 · 480p',width:854,height:480,aspectRatio:'16:9',resolution:'480p'},
    {label:'9:16 · 480p',width:480,height:854,aspectRatio:'9:16',resolution:'480p'},
    {label:'1:1 · 480p',width:480,height:480,aspectRatio:'1:1',resolution:'480p'},
    {label:'4:3 · 720p',width:960,height:720,aspectRatio:'4:3',resolution:'720p'},
    {label:'3:4 · 720p',width:720,height:960,aspectRatio:'3:4',resolution:'720p'},
    {label:'4:3 · 480p',width:640,height:480,aspectRatio:'4:3',resolution:'480p'},
    {label:'3:4 · 480p',width:480,height:640,aspectRatio:'3:4',resolution:'480p'},
  ];
  const grokProvider = {provider:'grok-channel',label:'Grok channel',models:['alias'],capabilities:{alias:{textToVideo:true}},videoOptions:{alias:{kind:'grok',sizes:grokSizes}}};
  it('renders published Grok presets for aliases and submits the selected 480p portrait size', async () => {
    api.providers.mockResolvedValue([grokProvider]);
    api.create.mockResolvedValue({...queued,id:'new-grok'});
    await mount();
    expect(screen.queryByRole('button',{name:/3:2/})).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:/^4:3 横屏/})).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:/^9:16 竖屏/}));
    await act(async()=>{
      fireEvent.click(screen.getByRole('button',{name:/^480p/}));
      fireEvent.change(screen.getByRole('textbox',{name:/视频提示词/}),{target:{value:'Portrait'}});
    });
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'生成视频'}))});
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({provider:'grok-channel',model:'alias',width:480,height:854}));
  });
  it.each(grokSizes)('submits $aspectRatio at $resolution after separate ratio/tier selection', async size => {
    api.providers.mockResolvedValue([grokProvider]);
    api.create.mockResolvedValue({...queued,id:'new-grok'});
    await mount();
    expect(screen.getByRole('button', { name: '720p' })).toHaveAttribute('aria-pressed', 'true');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: size.resolution })); });
    expect(screen.getByRole('group', { name: `${size.resolution} 预设尺寸` })).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${size.aspectRatio} `) })); });
    expect(screen.getByRole('button', { name: new RegExp(`^${size.aspectRatio} `) })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: size.resolution })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(`已选择 ${size.aspectRatio} · ${size.resolution}，参考尺寸 ${size.width} × ${size.height}`)).toBeInTheDocument();
    await act(async () => { fireEvent.change(screen.getByRole('textbox', { name: /视频提示词/ }), { target: { value: 'Separate size controls' } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成视频' })); });
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ width: size.width, height: size.height }));
  });
  it('preserves the resolution when changing ratios and the ratio when changing resolution', async () => {
    api.providers.mockResolvedValue([grokProvider]);
    await mount();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^480p/ })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^9:16 竖屏/ })); });
    expect(screen.getByRole('button', { name: '9:16 竖屏 480 × 854（参考）' })).toHaveAttribute('aria-pressed', 'true');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '720p' })); });
    expect(screen.getByRole('button', { name: '9:16 竖屏 720 × 1280（参考）' })).toHaveAttribute('aria-pressed', 'true');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^1:1 方形/ })); });
    expect(screen.getByRole('button', { name: '720p' })).toHaveAttribute('aria-pressed', 'true');
  });
  it.each([
    { ratio: '4:3', low: '640 × 480', high: '960 × 720' },
    { ratio: '3:4', low: '480 × 640', high: '720 × 960' },
  ])('preserves $ratio when switching resolution in either direction', async ({ ratio, low, high }) => {
    api.providers.mockResolvedValue([grokProvider]);
    await mount();
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${ratio} `) }));
    fireEvent.click(screen.getByRole('button', { name: '480p' }));
    expect(screen.getByRole('button', { name: new RegExp(`^${ratio} .*${low}`) })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('group', { name: '720p 预设尺寸' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '720p' }));
    expect(screen.getByRole('button', { name: new RegExp(`^${ratio} .*${high}`) })).toHaveAttribute('aria-pressed', 'true');
    expect(api.create).not.toHaveBeenCalled();
  });
  it('only shows the presets published for the selected tier', async () => {
    api.providers.mockResolvedValue([{
      ...grokProvider, videoOptions: { alias: { kind: 'grok', sizes: [grokSizes[0], grokSizes[4]] } },
    }]);
    await mount();
    expect(screen.queryByRole('button', { name: /^9:16/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '480p' }));
    expect(screen.getByRole('button', { name: /^9:16 竖屏 480 × 854/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: /^16:9/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '480p' })).toHaveAttribute('aria-pressed', 'true');
  });
  it('blocks incompatible dimensions after changing providers until explicitly selected', async () => {
    api.providers.mockResolvedValue([provider,grokProvider]);
    api.create.mockResolvedValue({...queued,id:'new-grok'});
    await mount();
    await act(async()=>{
      fireEvent.click(screen.getByRole('button',{name:'3:2 1152 × 768'}));
      fireEvent.change(screen.getByRole('combobox',{name:'供应商'}),{target:{value:'grok-channel'}});
      fireEvent.change(screen.getByRole('textbox',{name:/视频提示词/}),{target:{value:'Test'}});
    });
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'生成视频'}))});
    expect(api.create).not.toHaveBeenCalled();
    expect(screen.getByText(/不兼容的旧尺寸不会自动转换/)).toBeInTheDocument();
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:/^16:9 横屏/}))});
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'生成视频'}))});
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({width:1280,height:720}));
  });
  it('fails closed when an old backend does not publish size capabilities',async()=>{
    api.providers.mockResolvedValue([{...provider,videoOptions:undefined}]);
    await mount();
    await act(async()=>{fireEvent.change(screen.getByRole('textbox',{name:/视频提示词/}),{target:{value:'Test'}})});
    await act(async()=>{fireEvent.click(screen.getByRole('button',{name:'生成视频'}))});
    expect(api.create).not.toHaveBeenCalled();
    expect(screen.getByText(/未获取到视频尺寸能力/)).toBeInTheDocument();
  });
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
  it('defaults new video submissions to the published first preset without changing existing task dimensions', async () => {
    api.providers.mockResolvedValue([provider]);
    api.create.mockResolvedValue({ ...queued, id: 'new-wide-video', width: 1152, height: 648 });
    await mount();
    expect(screen.getByRole('button', { name: '16:9 1152 × 648' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '3:2 1152 × 768' })).toHaveAttribute('aria-pressed', 'false');
    await act(async () => {
      fireEvent.change(screen.getByRole('textbox', { name: /视频提示词/ }), { target: { value: 'Wide landscape video' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成视频' })); });
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ width: 1152, height: 648 }));
    expect(queued).toMatchObject({ width: 1152, height: 768 });
  });

  it('preserves a manually selected portrait ratio instead of forcing the default', async () => {
    api.providers.mockResolvedValue([provider]);
    api.create.mockResolvedValue({ ...queued, id: 'new-portrait-video', width: 648, height: 1152 });
    await mount();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '9:16 648 × 1152' }));
      fireEvent.change(screen.getByRole('textbox', { name: /视频提示词/ }), { target: { value: 'Portrait video' } });
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成视频' })); });
    expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ width: 648, height: 1152 }));
    expect(screen.getByRole('button', { name: '9:16 648 × 1152' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('does not create a player or download links for an old server remote-only result', async () => {
    api.list.mockResolvedValue({ items: [{ ...completed, videoUrl:'https://remote.invalid/content?secret=fixture' }] });
    await mount();expect(document.querySelector('video')).toBeNull();expect(screen.queryByRole('link',{name:'下载视频'})).not.toBeInTheDocument();
    expect(screen.getAllByText('待归档').length).toBeGreaterThan(0);expect(screen.queryByText('已完成')).not.toBeInTheDocument();
    await act(async()=>{await vi.advanceTimersByTimeAsync(60000)});expect(api.detail).not.toHaveBeenCalled();expect(api.create).not.toHaveBeenCalled();
  });
  it('refreshes pending archives only through local status reads, then exposes the signed local file',async()=>{
    const pending={...completed,videoUrl:'',mediaState:'pending_archive',reviewRequired:false};
    api.list.mockResolvedValue({items:[pending]});api.detail.mockResolvedValue({...completed,mediaState:'available',reviewRequired:false});await mount();
    expect(document.querySelector('video')).toBeNull();
    await act(async()=>{await vi.advanceTimersByTimeAsync(5000)});
    expect(screen.getByRole('link',{name:'下载视频'})).toHaveAttribute('href',completed.videoUrl);
    expect(document.querySelector('video')?.getAttribute('src')).toBe(completed.videoUrl);
    await act(async()=>{await vi.advanceTimersByTimeAsync(60000)});expect(api.detail).toHaveBeenCalledTimes(1);expect(api.create).not.toHaveBeenCalled();
  });
  it('review stops polling even if the generation is queued or provider-completed',async()=>{
    api.list.mockResolvedValue({items:[{...completed,mediaState:'needs_review',reviewRequired:true,videoUrl:'https://remote.invalid/asset'}, {...queued,id:'review-queued',reviewRequired:true}]});await mount();
    expect(screen.getAllByText('原片待核对').length).toBeGreaterThan(0);expect(screen.queryByText('已完成')).not.toBeInTheDocument();expect(document.querySelector('video')).toBeNull();
    await act(async()=>{await vi.advanceTimersByTimeAsync(60000)});expect(api.detail).not.toHaveBeenCalled();expect(api.create).not.toHaveBeenCalled();
  });
  it('failed media stays non-playable even if it has a local URL',async()=>{
    api.list.mockResolvedValue({items:[{...completed,status:'failed'}]});await mount();expect(document.querySelector('video')).toBeNull();expect(screen.queryByRole('link',{name:'下载视频'})).not.toBeInTheDocument();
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
    api.providers.mockResolvedValue([provider]);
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
