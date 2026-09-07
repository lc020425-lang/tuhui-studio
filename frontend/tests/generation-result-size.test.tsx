import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { AxiosAdapter } from 'axios';
import { api } from '../src/api';
import { GenerationResultSize, projectGeneratedImageSize } from '../src/features/generation/GenerationResultSize';
import { WorkspacePage } from '../src/pages/WorkspacePage';
import { useGenerateStore, useUserStore, type GenerateTask } from '../src/store';

const initialGenerate = useGenerateStore.getState();
const initialUser = useUserStore.getState();
const initialAdapter = api.defaults.adapter;
const mismatch = {
  requestedWidth: 1024, requestedHeight: 1024,
  actualWidth: 1254, actualHeight: 1254, matchesRequest: true,
};
const expectedMismatch = { ...mismatch, matchesRequest: false };

beforeEach(() => {
  vi.useFakeTimers();
  useUserStore.setState({ userId: 'size-fixture-user', username: 'size-fixture-user' });
  sessionStorage.setItem('ai-draw-hello-seen:size-fixture-user', '1');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  api.defaults.adapter = initialAdapter;
  useUserStore.setState(initialUser, true);
  useGenerateStore.setState(initialGenerate, true);
  sessionStorage.clear();
});

function taskFixture(id: string, resultIds: string[], width = 1024, height = 1024): GenerateTask {
  return {
    ...initialGenerate.tasks[0], id, name: id, status: 'generating',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    params: Object.freeze({ ...initialGenerate.params, prompt: 'Size fixture', width, height, provider: 'fixture', model: 'fixture-image' }),
    results: resultIds.map(resultId => ({ id: resultId, status: 'pending', imageUrl: '' })),
  };
}
function seedTasks(tasks: GenerateTask[]) {
  const active = tasks[0];
  useGenerateStore.setState({
    tasks, activeTaskId: active.id, params: active.params, mode: active.mode,
    results: active.results, isGenerating: true, history: [],
  });
}
function offlineStatuses(metadata: Record<string, unknown>, phases: Record<string, 'pending' | 'running' | 'failed'> = {}) {
  const requests: Array<{ method: string | undefined; url: string | undefined }> = [];
  const adapter: AxiosAdapter = async config => {
    requests.push({ method: config.method, url: config.url });
    let data: unknown;
    if (config.url === '/config/providers/image') data = [];
    else if (config.url === '/config/site') data = {};
    else if (config.url?.startsWith('/generate/status/')) {
      const id = config.url.slice('/generate/status/'.length);
      if (!Object.prototype.hasOwnProperty.call(metadata, id)) throw new Error('Unexpected status id: ' + id);
      data = { id, status: phases[id] || 'completed', imageUrl: phases[id] ? null : '/fixture-' + id + '.png', error: null, duration: 1200,
        ...(metadata[id] === undefined ? {} : { imageSize: metadata[id] }) };
    } else if (config.method === 'post' && config.url === '/generate/mismatch/keep') {
      data = { id: 'mismatch', kept: true, lifecycle: 'kept', keptAt: new Date().toISOString() };
    } else throw new Error('Unexpected request: ' + config.method + ' ' + config.url);
    return { data, status: 200, statusText: 'OK', headers: {}, config };
  };
  api.defaults.adapter = adapter;
  return requests;
}
async function settlePolling() {
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

describe('completed result size polling', () => {
  it('retains measured mismatch on the owning result without changing requests or completed actions', async () => {
    const active = taskFixture('active-task', ['mismatch', 'match']);
    const background = taskFixture('background-task', ['background'], 1792, 1024);
    seedTasks([active, background]);
    const requests = offlineStatuses({
      mismatch,
      match: { requestedWidth: 1024, requestedHeight: 1024, actualWidth: 1024, actualHeight: 1024, matchesRequest: false },
      background: { requestedWidth: 1792, requestedHeight: 1024, actualWidth: 1792, actualHeight: 1000, matchesRequest: true },
    });
    render(<WorkspacePage />);
    await settlePolling();
    const state = useGenerateStore.getState();
    expect(state.tasks[0].results[0]).toMatchObject({ status: 'completed', imageUrl: '/fixture-mismatch.png', imageSize: expectedMismatch });
    expect(state.tasks[0].results[1]).toMatchObject({ imageSize: { actualWidth: 1024, actualHeight: 1024, matchesRequest: true } });
    expect(state.tasks[1].results[0]).toMatchObject({ imageSize: { requestedWidth: 1792, actualHeight: 1000, matchesRequest: false } });
    expect(state.tasks.map(task => task.status)).toEqual(['completed', 'completed']);
    expect(state.params).toBe(active.params);
    expect(state.tasks[0].params).toBe(active.params);
    expect(state.tasks[1].params).toBe(background.params);
    expect(state.params).toMatchObject({ width: 1024, height: 1024 });
    expect(state.tasks[1].params).toMatchObject({ width: 1792, height: 1024 });
    expect(state.isGenerating).toBe(false);
    const notices = screen.getAllByRole('note', { name: '图片尺寸' });
    expect(notices).toHaveLength(2);
    expect(notices[0]).toHaveTextContent('请求尺寸：1024 × 1024 px');
    expect(notices[0]).toHaveTextContent('实际尺寸：1254 × 1254 px');
    expect(within(notices[0]).getByRole('status')).toHaveTextContent('实际尺寸与请求不一致');
    expect(within(notices[1]).queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByText('失败', { exact: true })).not.toBeInTheDocument();
    expect(screen.getAllByText('已完成', { exact: true })).toHaveLength(2);
    const image = screen.getAllByRole('img').find(element => element.getAttribute('src') === '/fixture-mismatch.png');
    expect(image).toBeDefined();
    // Completed output is still previewable; no browser or image fetching is involved in jsdom.
    fireEvent.click(image!);
    expect(screen.getByRole('button', { name: '关闭' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    fireEvent.click(screen.getAllByTitle('保存为认可产品图')[0]);
    await settlePolling();
    expect(useGenerateStore.getState().results[0]).toMatchObject({ kept: true, imageSize: expectedMismatch });
    expect(screen.getByTitle('取消保存')).toBeEnabled();
    const downloads: Array<{ href: string | null; name: string }> = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ href: this.getAttribute('href'), name: this.download });
    });
    fireEvent.click(screen.getByRole('checkbox', { name: '全选' }));
    fireEvent.click(screen.getByRole('button', { name: '批量下载' }));
    expect(downloads).toEqual([
      { href: '/fixture-mismatch.png', name: 'ai-1-mismatch.png' },
      { href: '/fixture-match.png', name: 'ai-2-match.png' },
    ]);
    // Metadata must survive existing persistence/recovery as well as a keep patch.
    const restored = useGenerateStore.persist.getOptions().merge!(
      { tasks: useGenerateStore.getState().tasks, activeTaskId: active.id }, initialGenerate,
    );
    expect(restored.results[0]).toMatchObject({ imageSize: expectedMismatch });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(requests.filter(request => request.url?.startsWith('/generate/status/'))).toHaveLength(3);
    expect(requests.filter(request => request.method === 'post').map(request => request.url)).toEqual(['/generate/mismatch/keep']);
    expect(useGenerateStore.getState().params).toMatchObject({ width: 1024, height: 1024 });
  });

  it.each([
    ['omitted', undefined], ['null', null], ['malformed', { ...mismatch, actualWidth: '1254' }],
  ])('keeps %s legacy metadata usable without claiming verified dimensions', async (_name, metadata) => {
    seedTasks([taskFixture('legacy-task', ['legacy'])]);
    offlineStatuses({ legacy: metadata });
    render(<WorkspacePage />);
    await settlePolling();
    expect(useGenerateStore.getState().results[0]).toMatchObject({ status: 'completed', imageUrl: '/fixture-legacy.png', imageSize: null });
    expect(screen.queryByRole('note', { name: '图片尺寸' })).not.toBeInTheDocument();
    expect(screen.queryByText(/实际尺寸/)).not.toBeInTheDocument();
    expect(screen.getByTitle('保存为认可产品图')).toBeEnabled();
    expect(screen.getByText('已完成', { exact: true })).toBeInTheDocument();
    expect(useGenerateStore.getState().params).toMatchObject({ width: 1024, height: 1024 });
  });
});


describe('generated size projection', () => {
  it('copies only numeric dimensions and derives a mismatch despite an inconsistent server flag', () => {
    const input = Object.freeze({ ...mismatch, message: '<script>not display metadata</script>' });
    const size = projectGeneratedImageSize(input);
    expect(size).toEqual(expectedMismatch);
    expect(size).not.toBe(input);
    expect(input.matchesRequest).toBe(true);
  });
  it('derives a match despite an inconsistent or missing server flag', () => {
    const dimensions = { requestedWidth: 1792, requestedHeight: 1024, actualWidth: 1792, actualHeight: 1024 };
    expect(projectGeneratedImageSize({ ...dimensions, matchesRequest: false })).toEqual({ ...dimensions, matchesRequest: true });
    expect(projectGeneratedImageSize(dimensions)).toEqual({ ...dimensions, matchesRequest: true });
  });
  it.each([
    [1024, 1254], [1254, 1024], [1792, 1024],
  ])('compares both actual axes (%i × %i), not area or a single side', (actualWidth, actualHeight) => {
    expect(projectGeneratedImageSize({ ...mismatch, actualWidth, actualHeight })).toMatchObject({ matchesRequest: false });
  });
  it('accepts positive integer boundary dimensions from 1 through 32768', () => {
    expect(projectGeneratedImageSize({ requestedWidth: 1, requestedHeight: 32768, actualWidth: 1, actualHeight: 32768 }))
      .toEqual({ requestedWidth: 1, requestedHeight: 32768, actualWidth: 1, actualHeight: 32768, matchesRequest: true });
  });
  for (const dimension of ['requestedWidth', 'requestedHeight', 'actualWidth', 'actualHeight']) {
    it.each([
      ['zero', 0], ['negative', -1], ['fractional', 1254.5], ['NaN', NaN], ['infinite', Infinity],
      ['too large', 32769], ['unsafe integer', Number.MAX_SAFE_INTEGER + 1], ['string', '1254'],
      ['text', '<img src=x>'], ['boolean', true], ['null', null], ['missing', undefined],
      ['array', [1254]], ['object', { value: 1254 }],
    ])('rejects ' + dimension + ' when %s', (_name, invalid) => {
      expect(projectGeneratedImageSize({ ...mismatch, [dimension]: invalid })).toBeNull();
    });
  }
  it.each([undefined, null, {}, [], [mismatch], '1024x1024', 1254, true])('ignores absent or malformed metadata (%j)', value => {
    expect(projectGeneratedImageSize(value)).toBeNull();
  });
});

describe('completed size notice', () => {
  it('shows readable request and actual dimensions and a non-failure warning', () => {
    render(<GenerationResultSize imageSize={mismatch} />);
    const notice = screen.getByRole('note', { name: '图片尺寸' });
    expect(notice).toHaveTextContent('请求尺寸：1024 × 1024 px');
    expect(notice).toHaveTextContent('实际尺寸：1254 × 1254 px');
    expect(screen.getByRole('status')).toHaveTextContent('实际尺寸与请求不一致');
    expect(screen.getByRole('status')).toHaveTextContent('图片已生成，可正常保存或下载');
    expect(screen.getByRole('status')).toHaveClass('text-[var(--status-warning)]');
    expect(notice).not.toHaveTextContent('失败');
  });
  it('shows matching dimensions without a warning, even when the raw flag is false', () => {
    render(<GenerationResultSize imageSize={{ ...mismatch, actualWidth: 1024, actualHeight: 1024, matchesRequest: false }} />);
    expect(screen.getByRole('note', { name: '图片尺寸' })).toHaveTextContent('请求尺寸：1024 × 1024 px');
    expect(screen.getByRole('note', { name: '图片尺寸' })).toHaveTextContent('实际尺寸：1024 × 1024 px');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
  it.each([undefined, null, { ...mismatch, actualHeight: '<script>size</script>' }, { ...mismatch, actualWidth: 0 }])(
    'does not invent verified measurements for missing or invalid persisted metadata (%j)', imageSize => {
      const { container } = render(<GenerationResultSize imageSize={imageSize} />);
      expect(container).toBeEmptyDOMElement();
    },
  );
});

describe('unverified status metadata', () => {
  it.each(['pending', 'running', 'failed'] as const)('does not retain or display measurements on a %s result', async phase => {
    seedTasks([taskFixture('unfinished-task', ['unfinished'])]);
    offlineStatuses({ unfinished: mismatch }, { unfinished: phase });
    render(<WorkspacePage />);
    await settlePolling();
    expect(useGenerateStore.getState().results[0]).not.toHaveProperty('imageSize');
    expect(screen.queryByRole('note', { name: '图片尺寸' })).not.toBeInTheDocument();
    expect(useGenerateStore.getState().params).toMatchObject({ width: 1024, height: 1024 });
  });
});


describe('request preset labels state the actual aspect ratio',()=>{
  it('does not label 1792×1024 or its portrait version as 16:9',async()=>{
    seedTasks([taskFixture('ratio-labels',[],1792,1024)]);offlineStatuses({});render(<WorkspacePage/>);await settlePolling();
    const size=screen.getByRole('combobox',{name:'尺寸'});
    expect(within(size).getByRole('option',{name:'1792×1024（7:4）'})).toHaveValue('1792x1024');
    expect(within(size).getByRole('option',{name:'1024×1792（4:7）'})).toHaveValue('1024x1792');
    expect(within(size).queryByRole('option',{name:'16:9'})).not.toBeInTheDocument();
    expect(useGenerateStore.getState().params).toMatchObject({width:1792,height:1024});
  });
});
