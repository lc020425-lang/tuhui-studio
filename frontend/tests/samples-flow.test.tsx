import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { useUserStore } from '../src/store';
import { sessionIdentity } from '../src/features/creation/scope';
import { SamplesPanel, type SamplesPanelProps } from '../src/features/samples/SamplesPanel';
import { getSamples, submitSamples, findSampleRequest, selectSample, reconcileSampleJob } from '../src/features/samples/api';
import type { SamplesView, SampleBatch, SampleResult } from '../src/features/samples/types';

const scheme = '40000000-0000-4000-8000-000000000001';
const assetId = '50000000-0000-4000-8000-000000000001';
const assetVersionId = '60000000-0000-4000-8000-000000000001';
const root = `/creation/schemes/${scheme}/samples`;
const now = '2026-09-06T00:00:00Z';
const result: SampleResult = { assetId, assetVersionId, previewPath: `/api/assets/${assetId}/versions/${assetVersionId}/preview`, contentPath: `/api/assets/${assetId}/versions/${assetVersionId}/content` };
const model = { selection: 'fixture:image', label: '人工声明图片模型', sizes: [{ value: '1536x864', width: 1536, height: 864, label: '1536 × 864（16:9）' }, { value: '1536x1024', width: 1536, height: 1024, label: '1536 × 1024（3:2）' }], qualities: ['medium', 'high'] as const, maxReferences: 2 };
function batch(patch: Partial<SampleBatch> = {}): SampleBatch {
  return { id: 'batch-1', inputRevision: 2, stale: false, createdAt: now, modelSelection: model.selection, size: '1536x864', quality: 'medium', references: [],
    jobs: ['succeeded', 'generating', 'failed'].map((status, i) => ({ id: `job-${i + 1}`, ordinal: i + 1, status: status as 'succeeded' | 'generating' | 'failed', modelAttempts: 1, storageAttempts: status === 'succeeded' ? 1 : 0, errorCode: status === 'failed' ? 'MODEL_FAILED' : null, createdAt: now, finishedAt: status === 'generating' ? null : now, result: status === 'succeeded' ? result : null })), ...patch };
}
const view = (patch: Partial<SamplesView> = {}): SamplesView => ({ revision: 5, inputRevision: 2, directionChoiceId: 'choice', models: [{ ...model, qualities: [...model.qualities] }], blockers: [], selectedSample: null, batches: [], page: 1, hasMore: false, canReconcile: false, ...patch });
type Reply = { data?: unknown; status?: number };
type Request = { config: InternalAxiosRequestConfig; body: Record<string, unknown> };
const handlers = new Map<string, (request: Request) => Reply | Promise<Reply>>();
const originalAdapter = api.defaults.adapter;
let requests: Request[];
const respond = (method: string, url: string, data: unknown, status = 200) => handlers.set(`${method} ${url}`, () => ({ data, status }));
const sent = (method: string, url?: string) => requests.filter(r => r.config.method === method && (!url || r.config.url === url));
const deferred = <T,>() => { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { resolve, reject, promise }; };
const changed = vi.fn();
function props(patch: Partial<SamplesPanelProps> = {}): SamplesPanelProps { return { schemeId: scheme, identity: sessionIdentity(), revision: 5, inputRevision: 2, parentBlocked: { dirty: false, busy: false, needsRefresh: false, read: false }, onWorkspaceChanged: changed, ...patch }; }
const submit = () => screen.getByRole('button', { name: '提交新一轮试样' });
async function ready() { await waitFor(() => expect(submit()).toBeEnabled()); }
async function choose(name = '采用试样 1') { const button = await screen.findByRole('button', { name }); await waitFor(() => expect(button).toBeEnabled()); fireEvent.click(button); }

beforeEach(() => {
  requests = []; handlers.clear(); changed.mockReset();
  useUserStore.setState({ token: 'isolated-sample-user', userId: 'owner', roles: ['operator'], permissions: null });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:isolated-preview');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  let uuid = 0; vi.spyOn(crypto, 'randomUUID').mockImplementation(() => `10000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`);
  respond('get', root, view());
  const adapter: AxiosAdapter = async config => {
    const request = { config, body: config.data ? JSON.parse(config.data) : {} }; requests.push(request);
    let reply: Reply;
    const handler = handlers.get(`${config.method} ${config.url}`);
    if (handler) reply = await handler(request);
    else if (config.url === `/assets/${assetId}`) reply = { data: { id: assetId, versions: [{ id: assetVersionId, assetId, name: '试样', number: 1, mime: 'image/png', width: 1536, height: 864, bytes: 7, checksum: 'fixture', createdById: 'owner', createdAt: now, description: '', previewPath: result.previewPath, contentPath: result.contentPath }] } };
    else if (config.url === `/assets/${assetId}/versions/${assetVersionId}/preview`) reply = { data: new Blob(['fixture'], { type: 'image/png' }) };
    else throw new AxiosError(`Unexpected isolated request: ${config.url}`, 'ERR_NETWORK', config);
    const response = { data: reply.data, status: reply.status ?? 200, statusText: 'fixture', headers: {}, config };
    if (response.status >= 400) throw new AxiosError('fixture failure', 'ERR_BAD_RESPONSE', config, undefined, response);
    return response;
  };
  api.defaults.adapter = adapter;
});
afterEach(() => { cleanup(); vi.useRealTimers(); api.defaults.adapter = originalAdapter; });
// jsdom does not implement the browser's object-URL methods.
if (!URL.createObjectURL) URL.createObjectURL = () => '';
if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};

describe('samples wire contract, with no network adapter', () => {
  it('uses only protected relative endpoints, cancellation, exact fields and unchanged size/quality', async () => {
    const signal = new AbortController().signal;
    const body = { revision: 5, inputRevision: 2, requestKey: crypto.randomUUID(), modelSelection: model.selection, size: '1536x1024', quality: 'high' as const, count: 4 };
    respond('post', root, { batchId: 'batch', view: view() }, 202);
    respond('get', `${root}/by-request/${body.requestKey}`, { batchId: 'batch', view: view() });
    respond('post', `/creation/schemes/${scheme}/sample-selection`, view());
    respond('post', '/creation/image-jobs/job-1/reconcile', { success: true });
    await getSamples(scheme, 2, signal);
    await submitSamples(scheme, { ...body, ...{ base64: 'not-forwarded', productReference: 'not-forwarded' } }, signal);
    await findSampleRequest(scheme, body.requestKey, signal);
    await selectSample(scheme, 5, 'job-1', signal);
    await reconcileSampleJob('job-1', '已经在提供商后台人工核对完成', signal);
    expect(sent('post', root)[0].body).toEqual(body);
    expect(sent('get', root)[0].config.params).toEqual({ page: 2 });
    expect(sent('post', `/creation/schemes/${scheme}/sample-selection`)[0].body).toEqual({ revision: 5, jobId: 'job-1' });
    expect(sent('post', '/creation/image-jobs/job-1/reconcile')[0].body).toEqual({ confirmed: true, note: '已经在提供商后台人工核对完成' });
    for (const { config } of requests) { expect(config.signal).toBe(signal); expect(config.baseURL).toBe('/api'); expect(config.url).not.toMatch(/https?:|sub2api|generate/); }
  });
});

describe('persistent samples panel', () => {
  it('loads empty history, shows actual pixels/ratios and never invents progress or whole-set actions', async () => {
    render(<SamplesPanel {...props()} />); await ready();
    expect(screen.getByText(/尚无试样记录/)).toBeInTheDocument();
    expect(screen.getByRole('option', { name: '1536 × 864（16:9）' })).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /整套生成|生成整套/ })).not.toBeInTheDocument();
    expect(sent('post')).toHaveLength(0);
  });
  it('makes each success privately previewable without waiting for siblings; old and failed jobs cannot be selected', async () => {
    respond('get', root, view({ batches: [batch(), batch({ id: 'old', createdAt: '2026-09-04T00:00:00Z', stale: true, inputRevision: 1, jobs: [{ ...batch().jobs[0], id: 'old-job', ordinal: 4 }] })] }));
    render(<SamplesPanel {...props()} />);
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(2));
    for (const image of screen.getAllByRole('img')) expect(image).toHaveAttribute('src', 'blob:isolated-preview');
    expect(screen.getByRole('button', { name: '采用试样 3' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '采用试样 4' })).toBeDisabled();
    expect(screen.getByText(/生成中/)).toBeInTheDocument();
    expect(screen.getByText(/MODEL_FAILED/)).toBeInTheDocument();
    expect(sent('post')).toHaveLength(0);
  });
  it('polls only GET, preserves successful results on refresh failure, marks stale and recovers', async () => {
    vi.useFakeTimers(); respond('get', root, view({ batches: [batch()] }));
    render(<SamplesPanel {...props()} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    respond('get', root, {}, 503);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(screen.getByText(/已知结果已过期/)).toBeInTheDocument();
    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:isolated-preview');
    expect(screen.getByRole('button', { name: '刷新试样记录' })).toBeEnabled();
    expect(submit()).toBeDisabled();
    respond('get', root, view({ batches: [batch({ jobs: batch().jobs.filter(job => job.status !== 'generating') })] }));
    fireEvent.click(screen.getByRole('button', { name: '刷新试样记录' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.queryByText(/已知结果已过期/)).not.toBeInTheDocument();
    expect(sent('post')).toHaveLength(0);
  });
  it('retains an unknown POST body/UUID, treats lookup 404 as not found, and retries only explicitly with the same body', async () => {
    respond('post', root, {}, 503); render(<SamplesPanel {...props()} />); await ready();
    fireEvent.change(screen.getByLabelText('试样数量'), { target: { value: '4' } });
    fireEvent.change(screen.getByLabelText('实际输出尺寸'), { target: { value: '1536x1024' } });
    fireEvent.click(submit());
    await screen.findByRole('button', { name: '查询提交结果' });
    const original = sent('post', root)[0].body;
    expect(original).toMatchObject({ revision: 5, inputRevision: 2, count: 4, size: '1536x1024', quality: 'medium' });
    respond('get', `${root}/by-request/${original.requestKey}`, {}, 404);
    fireEvent.click(screen.getByRole('button', { name: '查询提交结果' }));
    await screen.findByText(/尚未找到.*不代表未执行/);
    expect(sent('post', root)).toHaveLength(1);
    expect(submit()).toBeDisabled();
    respond('post', root, { batchId: 'batch-1', view: view({ batches: [batch()] }) }, 202);
    fireEvent.click(screen.getByRole('button', { name: '以原请求标识重试' }));
    await screen.findByRole('img');
    expect(sent('post', root)).toHaveLength(2);
    expect(sent('post', root)[1].body).toEqual(original);
    expect(screen.queryByRole('button', { name: '查询提交结果' })).not.toBeInTheDocument();
    await ready(); fireEvent.click(submit());
    await waitFor(() => expect(sent('post', root)).toHaveLength(3));
    expect(sent('post', root)[2].body.requestKey).not.toBe(original.requestKey);
  });
  it('recovers an unknown submission by GET without re-posting', async () => {
    respond('post', root, {}, 503); render(<SamplesPanel {...props()} />); await ready(); fireEvent.click(submit());
    await screen.findByRole('button', { name: '查询提交结果' });
    const key = sent('post', root)[0].body.requestKey;
    respond('get', `${root}/by-request/${key}`, { batchId: 'batch-1', view: view({ batches: [batch()] }) });
    fireEvent.click(screen.getByRole('button', { name: '查询提交结果' }));
    await screen.findByRole('img'); expect(sent('post', root)).toHaveLength(1);
  });
  it('merges additional history and keeps it when polling page one', async () => {
    respond('get', root, view({ batches: [batch({ jobs: [] })], hasMore: true }));
    render(<SamplesPanel {...props()} />); await ready();
    respond('get', root, view({ batches: [batch({ id: 'history', createdAt: '2026-09-05T00:00:00Z', inputRevision: 1, stale: true, jobs: [] })], page: 2, hasMore: false }));
    fireEvent.click(screen.getByRole('button', { name: '加载更早轮次' }));
    await screen.findByText(/history/);
    expect(screen.getAllByRole('region', { name: /^试样轮次/ })[0]).toHaveAccessibleName('试样轮次 batch-1');
    handlers.set(`get ${root}`, ({ config }) => ({ data: config.params.page === 1
      ? view({ batches: [batch({ jobs: [] })], hasMore: true })
      : view({ batches: [batch({ id: 'history', createdAt: '2026-09-05T00:00:00Z', inputRevision: 1, stale: true, jobs: [] })], page: 2 }) }));
    fireEvent.click(screen.getByRole('button', { name: '刷新试样记录' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '刷新试样记录' })).toBeEnabled());
    expect(screen.queryByText(/已知结果已过期/)).not.toBeInTheDocument();
    expect(screen.getByText(/history/)).toBeInTheDocument();
    expect(screen.getByText(/batch-1/)).toBeInTheDocument();
  });

  it('refreshes loaded older jobs and keeps the next history page after a poll', async () => {
    vi.useFakeTimers();
    const older = batch({ id: 'older', createdAt: '2026-09-05T00:00:00Z', jobs: [{ ...batch().jobs[1], id: 'older-job' }] });
    const pages = new Map<number, SamplesView>([
      [1, view({ batches: [batch({ jobs: [] })], hasMore: true })],
      [2, view({ batches: [older], page: 2, hasMore: true })],
      [3, view({ batches: [batch({ id: 'oldest', createdAt: '2026-09-04T00:00:00Z', jobs: [] })], page: 3 })],
    ]);
    handlers.set(`get ${root}`, ({ config }) => ({ data: pages.get(config.params.page) }));
    render(<SamplesPanel {...props()} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole('button', { name: '加载更早轮次' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(within(screen.getByRole('region', { name: '试样轮次 older' })).getByText(/生成中/)).toBeInTheDocument();
    pages.set(2, view({ batches: [{ ...older, jobs: [{ ...batch().jobs[0], id: 'older-job' }] }], page: 2, hasMore: true }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(within(screen.getByRole('region', { name: '试样轮次 older' })).getByText(/已成功/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '加载更早轮次' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(sent('get', root).at(-1)?.config.params).toEqual({ page: 3 });
    expect(screen.getByText('oldest')).toBeInTheDocument();
    expect(sent('post')).toHaveLength(0);
  });
  it('follows a shifted history boundary when new rounds push a loaded job into the next page', async () => {
    vi.useFakeTimers();
    const older = batch({ id: 'older', createdAt: '2026-09-05T00:00:00Z', jobs: [{ ...batch().jobs[1], id: 'older-job' }] });
    const pages = new Map<number, SamplesView>([
      [1, view({ batches: [batch({ jobs: [] })], hasMore: true })],
      [2, view({ batches: [older], page: 2 })],
    ]);
    handlers.set(`get ${root}`, ({ config }) => ({ data: pages.get(config.params.page) }));
    render(<SamplesPanel {...props()} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole('button', { name: '加载更早轮次' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    pages.set(1, view({ batches: [batch({ id: 'newest', createdAt: '2026-09-07T00:00:00Z', jobs: [] })], hasMore: true }));
    pages.set(2, view({ batches: [batch({ jobs: [] })], page: 2, hasMore: true }));
    pages.set(3, view({ batches: [{ ...older, jobs: [{ ...batch().jobs[0], id: 'older-job' }] }], page: 3 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(within(screen.getByRole('region', { name: '试样轮次 older' })).getByText(/已成功/)).toBeInTheDocument();
    expect(screen.getAllByRole('region', { name: /^试样轮次/ }).map(item => item.getAttribute('aria-label'))).toEqual(['试样轮次 newest', '试样轮次 batch-1', '试样轮次 older']);
    expect(screen.queryByRole('button', { name: '加载更早轮次' })).not.toBeInTheDocument();
    const reads = sent('get', root).length;
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(sent('get', root)).toHaveLength(reads);
    expect(sent('post')).toHaveLength(0);
  });
  it('retains known results but blocks adoption when an older page fails during refresh', async () => {
    const pages = new Map<number, Reply>([
      [1, { data: view({ batches: [batch({ jobs: [] })], hasMore: true }) }],
      [2, { data: view({ batches: [batch({ id: 'older', createdAt: '2026-09-05T00:00:00Z', jobs: [batch().jobs[0]] })], page: 2 }) }],
    ]);
    handlers.set(`get ${root}`, ({ config }) => pages.get(config.params.page)!);
    render(<SamplesPanel {...props()} />); await ready();
    fireEvent.click(screen.getByRole('button', { name: '加载更早轮次' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '采用试样 1' })).toBeEnabled());
    pages.set(2, { status: 503 });
    fireEvent.click(screen.getByRole('button', { name: '刷新试样记录' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '刷新试样记录' })).toBeEnabled());
    expect(screen.getByText(/已知结果已过期/)).toBeInTheDocument();
    expect(screen.getByRole('img')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '采用试样 1' })).toBeDisabled();
    expect(sent('post')).toHaveLength(0);
  });

  it.each(['lookup', 'retry'] as const)('keeps intervening history reachable when %s restores a detached third page', async recovery => {
    const first = batch({ jobs: [], createdAt: '2026-09-06T00:00:00Z' });
    const middle = batch({ id: 'middle', jobs: [], createdAt: '2026-09-05T00:00:00Z' });
    const recovered = batch({ id: 'recovered', jobs: [], createdAt: '2026-09-04T00:00:00Z' });
    const pages = new Map<number, SamplesView>([
      [1, view({ batches: [first], hasMore: true })],
      [2, view({ batches: [middle], page: 2, hasMore: true })],
      [3, view({ batches: [recovered], page: 3 })],
    ]);
    handlers.set(`get ${root}`, ({ config }) => ({ data: pages.get(config.params.page) }));
    respond('post', root, {}, 503);
    render(<SamplesPanel {...props()} />); await ready(); fireEvent.click(submit());
    await screen.findByRole('button', { name: '查询提交结果' });
    const key = sent('post', root)[0].body.requestKey;
    const response = { batchId: 'recovered', view: pages.get(3) };
    if (recovery === 'lookup') respond('get', `${root}/by-request/${key}`, response);
    else respond('post', root, response, 202);
    fireEvent.click(screen.getByRole('button', { name: recovery === 'lookup' ? '查询提交结果' : '以原请求标识重试' }));
    await screen.findByText('recovered');
    const more = screen.getByRole('button', { name: '加载更早轮次' });
    expect(more).toBeEnabled(); fireEvent.click(more);
    await screen.findByText('middle');
    expect(sent('get', root).at(-1)?.config.params).toEqual({ page: 2 });
    expect(screen.getAllByRole('region', { name: /^试样轮次/ }).map(item => item.getAttribute('aria-label'))).toEqual(['试样轮次 batch-1', '试样轮次 middle', '试样轮次 recovered']);
    fireEvent.click(screen.getByRole('button', { name: '加载更早轮次' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '加载更早轮次' })).not.toBeInTheDocument());
    expect(screen.getAllByRole('region', { name: /^试样轮次/ })).toHaveLength(3);
    expect(sent('post', root)).toHaveLength(recovery === 'lookup' ? 1 : 2);
  });
  it('does not let loading a later page clear a failed visible-history refresh', async () => {
    const pages = new Map<number, Reply>([
      [1, { data: view({ batches: [batch({ jobs: [] })], hasMore: true }) }],
      [2, { data: view({ batches: [batch({ id: 'older', createdAt: '2026-09-05T00:00:00Z', jobs: [batch().jobs[0]] })], page: 2, hasMore: true }) }],
      [3, { data: view({ batches: [batch({ id: 'oldest', createdAt: '2026-09-04T00:00:00Z', jobs: [] })], page: 3 }) }],
    ]);
    handlers.set(`get ${root}`, ({ config }) => pages.get(config.params.page)!);
    render(<SamplesPanel {...props()} />); await ready();
    fireEvent.click(screen.getByRole('button', { name: '加载更早轮次' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '采用试样 1' })).toBeEnabled());
    const goodPage = pages.get(2)!; pages.set(2, { status: 503 });
    fireEvent.click(screen.getByRole('button', { name: '刷新试样记录' }));
    await screen.findByText(/已知结果已过期/);
    const more = screen.getByRole('button', { name: '加载更早轮次' });
    expect(more).toBeDisabled(); fireEvent.click(more);
    expect(sent('get', root).some(request => request.config.params.page === 3)).toBe(false);
    expect(screen.getByRole('button', { name: '采用试样 1' })).toBeDisabled();
    pages.set(2, goodPage); fireEvent.click(screen.getByRole('button', { name: '刷新试样记录' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '采用试样 1' })).toBeEnabled());
    expect(screen.getByRole('button', { name: '加载更早轮次' })).toBeEnabled();
  });
  it('drops an older A response after A → B → A and drops results on role change', async () => {
    const late = deferred<Reply>(); handlers.set(`get ${root}`, () => late.promise);
    const p = props(); const mounted = render(<SamplesPanel {...p} />);
    await waitFor(() => expect(sent('get', root)).toHaveLength(1));
    respond('get', '/creation/schemes/B/samples', view({ blockers: ['B-only'] }));
    mounted.rerender(<SamplesPanel {...p} schemeId="B" />); await screen.findByText(/B-only/);
    respond('get', root, view({ blockers: ['new-A'] })); mounted.rerender(<SamplesPanel {...p} />); await screen.findByText(/new-A/);
    await act(async () => { late.resolve({ data: view({ blockers: ['old-A'] }) }); });
    expect(screen.queryByText(/old-A/)).not.toBeInTheDocument();
    act(() => useUserStore.setState({ roles: ['admin'] }));
    expect(screen.queryByText(/new-A/)).not.toBeInTheDocument();
    expect(submit()).toBeDisabled();
  });
  it('resets obsolete parameters when a model or its contract changes', async () => {
    const small = { selection: 'fixture:small', label: '小图契约', sizes: [{ value: '1024x1024', width: 1024, height: 1024, label: '1024 × 1024（1:1）' }], qualities: ['low'] as const, maxReferences: 1 };
    respond('get', root, view({ models: [{ ...model, qualities: [...model.qualities] }, { ...small, qualities: [...small.qualities] }] }));
    render(<SamplesPanel {...props()} />); await ready();
    fireEvent.change(screen.getByLabelText('图片任务模型'), { target: { value: small.selection } });
    expect(screen.getByLabelText('实际输出尺寸')).toHaveValue('1024x1024');
    expect(screen.getByLabelText('图片质量')).toHaveValue('low');
    respond('get', root, view({ models: [{ ...small, qualities: ['high'], sizes: [{ value: '2048x2048', width: 2048, height: 2048, label: '2048 × 2048（1:1）' }] }] }));
    fireEvent.click(screen.getByRole('button', { name: '刷新试样记录' }));
    await waitFor(() => expect(screen.getByLabelText('实际输出尺寸')).toHaveValue('2048x2048'));
    expect(screen.getByLabelText('图片质量')).toHaveValue('high');
  });
  it.each(['dirty', 'busy', 'needsRefresh', 'read'] as const)('blocks mutations for parent %s while keeping history visible', async key => {
    respond('get', root, view({ batches: [batch()] }));
    render(<SamplesPanel {...props({ parentBlocked: { dirty: false, busy: false, needsRefresh: false, read: false, [key]: true } })} />);
    await screen.findByRole('img'); expect(submit()).toBeDisabled();
    expect(screen.getByRole('button', { name: '采用试样 1' })).toBeDisabled();
    expect(sent('post')).toHaveLength(0);
  });
  it('does not select a current result with an inaccessible asset or unsafe path', async () => {
    respond('get', `/assets/${assetId}`, {}, 403);
    respond('get', root, view({ batches: [batch()] }));
    render(<SamplesPanel {...props()} />);
    await screen.findByText(/无法读取此试样/);
    expect(screen.getByRole('button', { name: '采用试样 1' })).toBeDisabled();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
  it('requires admin authority, explicit confirmation and a 12-character note to reconcile without a model request', async () => {
    useUserStore.setState({ roles: ['admin'] });
    const unknown = { ...batch().jobs[1], status: 'interrupted' as const, errorCode: 'MODEL_OUTCOME_UNKNOWN' };
    respond('get', root, view({ canReconcile: true, batches: [batch({ jobs: [unknown] })] }));
    respond('post', '/creation/image-jobs/job-2/reconcile', { success: true });
    render(<SamplesPanel {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: '已在提供商核对后释放未知占位' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/勿输入.*Key/)).toBeInTheDocument();
    const confirm = within(dialog).getByRole('button', { name: '确认释放占位' }); expect(confirm).toBeDisabled();
    fireEvent.click(within(dialog).getByLabelText(/我已在提供商核对/));
    fireEvent.change(within(dialog).getByLabelText('核对说明'), { target: { value: '太短' } }); expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('核对说明'), { target: { value: '已在提供商后台核对该请求结束且无需重新生成' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent('post')).toHaveLength(1);
    expect(sent('post')[0].body).toEqual({ confirmed: true, note: '已在提供商后台核对该请求结束且无需重新生成' });
    expect(sent('get', root).length).toBeGreaterThan(1);
  });
  it('marks retained history stale if the chosen direction changes without changing inputRevision', async () => {
    respond('get', root, view({ batches: [batch({ jobs: [batch().jobs[0]] })] }));
    render(<SamplesPanel {...props()} />);
    const choose = await screen.findByRole('button', { name: '采用试样 1' });
    await waitFor(() => expect(choose).toBeEnabled());
    respond('get', root, view({ revision: 6, directionChoiceId: 'different-direction', batches: [] }));
    fireEvent.click(screen.getByRole('button', { name: '刷新试样记录' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '刷新试样记录' })).toBeEnabled());
    expect(choose).toBeDisabled();
    expect(screen.getByRole('img')).toBeInTheDocument();
  });
  it('can adopt an already-created accessible current sample even when the provider Key is no longer configured', async () => {
    respond('get', root, view({ models: [], blockers: ['api_key_not_configured'], batches: [batch({ jobs: [batch().jobs[0]] })] }));
    respond('post', `/creation/schemes/${scheme}/sample-selection`, view({ revision: 6, selectedSample: { ...result, id: 'selected', jobId: 'job-1', batchId: 'batch-1' } }));
    render(<SamplesPanel {...props()} />); await choose();
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(sent('post', root)).toHaveLength(0);
  });
  it('does not grant reconciliation solely from stale authority inconsistent with the user role', async () => {
    respond('get', root, view({ canReconcile: true, batches: [batch({ jobs: [{ ...batch().jobs[1], status: 'interrupted' }] })] }));
    render(<SamplesPanel {...props()} />); await ready();
    expect(screen.queryByRole('button', { name: '已在提供商核对后释放未知占位' })).not.toBeInTheDocument();
  });
  it('retains independent batches on a new UUID and restores them after remount using only history GETs', async () => {
    let submitted = 0;
    handlers.set(`post ${root}`, () => { submitted++; return { status: 202, data: { batchId: `batch-${submitted}`, view: view({ batches: [batch({ id: `batch-${submitted}`, jobs: [] })] }) } }; });
    const mounted = render(<SamplesPanel {...props()} />); await ready(); fireEvent.click(submit());
    await screen.findByText('batch-1'); await ready(); fireEvent.click(submit());
    await screen.findByText('batch-2');
    expect(screen.getByText('batch-1')).toBeInTheDocument();
    expect(sent('post', root)[0].body.requestKey).not.toBe(sent('post', root)[1].body.requestKey);
    mounted.unmount();
    respond('get', root, view({ batches: [batch({ id: 'batch-2', jobs: [] }), batch({ jobs: [] })] }));
    render(<SamplesPanel {...props()} />); await screen.findByText('batch-2');
    expect(screen.getByText('batch-1')).toBeInTheDocument();
    expect(sent('post', root)).toHaveLength(2);
  });
  it('clears protected images and releases Blob URLs on a role transition', async () => {
    respond('get', root, view({ batches: [batch({ jobs: [batch().jobs[0]] })] }));
    render(<SamplesPanel {...props()} />); await screen.findByRole('img');
    act(() => useUserStore.setState({ roles: ['admin'] }));
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:isolated-preview');
    expect(submit()).toBeDisabled();
  });
  it('rejects public URLs before asset requests and never places them on an img', async () => {
    const unsafe = { ...result, previewPath: 'https://public.invalid/not-allowed.png' };
    respond('get', root, view({ batches: [batch({ jobs: [{ ...batch().jobs[0], result: unsafe }] })] }));
    render(<SamplesPanel {...props()} />);
    await screen.findByText(/无法读取此试样/);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '采用试样 1' })).toBeDisabled();
    expect(requests.every(request => request.config.url === root)).toBe(true);
  });
  it('can recover from an initial read failure and enforces the 1..4 submission count', async () => {
    respond('get', root, {}, 503); render(<SamplesPanel {...props()} />);
    await screen.findByText(/暂时无法确认服务器状态/);
    expect(submit()).toBeDisabled();
    expect(screen.getByRole('button', { name: '刷新试样记录' })).toBeEnabled();
    respond('get', root, view()); fireEvent.click(screen.getByRole('button', { name: '刷新试样记录' })); await ready();
    for (const value of ['0', '5', '1.5', '']) {
      fireEvent.change(screen.getByLabelText('试样数量'), { target: { value } }); expect(submit()).toBeDisabled();
    }
    expect(sent('post')).toHaveLength(0);
  });
  it('does not expose reconcile for ordinary users', async () => {
    respond('get', root, view({ batches: [batch({ jobs: [{ ...batch().jobs[1], status: 'interrupted' }] })] }));
    render(<SamplesPanel {...props()} />); await ready();
    expect(screen.queryByRole('button', { name: '已在提供商核对后释放未知占位' })).not.toBeInTheDocument();
  });

  it('removes private previews and disables recovery writes when request lookup loses access', async () => {
    respond('get', root, view({ batches: [batch({ jobs: [batch().jobs[0]] })] }));
    respond('post', root, {}, 503);
    render(<SamplesPanel {...props()} />); await screen.findByRole('img'); await ready();
    fireEvent.click(submit()); await screen.findByRole('button', { name: '查询提交结果' });
    const key = sent('post', root)[0].body.requestKey;
    respond('get', `${root}/by-request/${key}`, {}, 403);
    fireEvent.click(screen.getByRole('button', { name: '查询提交结果' }));
    await screen.findByText(/方案或图片不可访问/);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:isolated-preview');
    expect(screen.getByRole('button', { name: '以原请求标识重试' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '查询提交结果' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '以原请求标识重试' }));
    expect(sent('post', root)).toHaveLength(1);
    // A successful explicit history refresh restores access without discarding the original key.
    respond('get', root, view());
    fireEvent.click(screen.getByRole('button', { name: '刷新试样记录' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '查询提交结果' })).toBeEnabled());
    expect(screen.getByText(String(key))).toBeInTheDocument();
  });
  it('explains invalid sample quantities beside the field and clears the error when corrected', async () => {
    render(<SamplesPanel {...props()} />); await ready();
    const quantity = screen.getByLabelText('试样数量');
    for (const value of ['0', '5', '1.5', '']) {
      fireEvent.change(quantity, { target: { value } });
      expect(quantity).toHaveAttribute('aria-invalid', 'true');
      expect(quantity).toHaveAccessibleDescription(/请输入 1–4 的整数/);
      expect(submit()).toBeDisabled();
    }
    fireEvent.change(quantity, { target: { value: '2' } });
    expect(quantity).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText(/请输入 1–4 的整数/)).not.toBeInTheDocument();
    expect(submit()).toBeEnabled(); expect(sent('post')).toHaveLength(0);
  });
  it('explains unavailable completed output without inventing a preview or permitting adoption', async () => {
    respond('get', root, view({ batches: [batch({ jobs: [{ ...batch().jobs[0], result: null }] })] }));
    render(<SamplesPanel {...props()} />); await ready();
    expect(screen.getByText(/任务已完成，但试样文件当前不可访问/)).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '采用试样 1' })).toBeDisabled();
  });
  it('explains safe recovery for storage failures while retaining the diagnostic code', async () => {
    respond('get', root, view({ batches: [batch({ jobs: [{ ...batch().jobs[2], errorCode: 'STORAGE_RETRIES_EXHAUSTED' }] })] }));
    render(<SamplesPanel {...props()} />); await ready();
    expect(screen.getByText(/图片保存重试已用尽.*不会自动重新请求模型/)).toBeInTheDocument();
    expect(screen.getByText(/错误代码：STORAGE_RETRIES_EXHAUSTED/)).toBeInTheDocument();
    expect(sent('post')).toHaveLength(0);
  });
  it('shows one instruction for each missing direction or model rather than duplicate setup warnings', async () => {
    respond('get', root, view({ directionChoiceId: null, models: [], blockers: ['direction_required', 'image_task_model_unavailable'] }));
    render(<SamplesPanel {...props()} />);
    await screen.findByText(/请先采用当前输入版本的文字方向/);
    expect(screen.getAllByText(/请先采用当前输入版本的文字方向/)).toHaveLength(1);
    expect(screen.getAllByText(/尚无可调用的图片模型/)).toHaveLength(1);
    expect(screen.queryByText('image_task_model_unavailable')).not.toBeInTheDocument();
    expect(submit()).toBeDisabled(); expect(sent('post')).toHaveLength(0);
  });
  it('defaults to the approved two samples without submitting automatically',async()=>{
    render(<SamplesPanel {...props()}/>);await ready();expect(screen.getByLabelText('试样数量')).toHaveValue(2);expect(sent('post',root)).toHaveLength(0);
  });

});
