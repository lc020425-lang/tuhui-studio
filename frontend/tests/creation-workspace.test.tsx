import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type AxiosRequestConfig, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, Link, RouterProvider, useLocation } from 'react-router-dom';
import { CreateStudioPage } from '../src/pages/CreateStudioPage';
import { WorkspaceEditor } from '../src/features/creation/WorkspaceEditor';
import { sessionIdentity } from '../src/features/creation/scope';
import { api } from '../src/api';
import { useUserStore } from '../src/store';

const owner = '10000000-0000-4000-8000-000000000001';
const projectId = '20000000-0000-4000-8000-000000000001';
const projectB = '20000000-0000-4000-8000-000000000002';
const platformId = '30000000-0000-4000-8000-000000000001';
const schemeId = '40000000-0000-4000-8000-000000000001';
const schemeB = '40000000-0000-4000-8000-000000000002';
const assetId = '50000000-0000-4000-8000-000000000001';
const versionId = '60000000-0000-4000-8000-000000000001';
const versionB = '60000000-0000-4000-8000-000000000002';
const skillId = '70000000-0000-4000-8000-000000000001';
const skillVersion = '71000000-0000-4000-8000-000000000001';
const runId = '80000000-0000-4000-8000-000000000001';
const directionId = '90000000-0000-4000-8000-000000000001';
const timestamp = '2026-09-06T08:00:00.000Z';
const model = { selection: 'vision:configured', provider: 'vision', model: 'configured', label: '已配置的读图策划模型' };
const project = (id = projectId, name = '杯具项目') => ({ id, name, sku: id === projectId ? 'CUP-1' : 'CUP-2', description: '', productRules: {}, ownerId: owner, createdById: owner, revision: 1, visibility: 'private', createdAt: timestamp, updatedAt: timestamp });
const scheme = (id = schemeId, name = '主图方案', pid = projectId) => ({ id, name, projectId: pid, platformId, visibility: 'inherit', ownerId: owner, createdById: owner, stage: 'requirements', managed: true, revision: 1, createdAt: timestamp, updatedAt: timestamp });
const version = (id = versionId, number = 1) => ({ id, assetId, number, name: '产品原图', description: '素材库说明不是本次用途', mime: 'image/png', width: 400, height: 400, bytes: 100, checksum: 'checksum', createdById: owner, createdAt: timestamp, previewPath: `/api/assets/${assetId}/versions/${id}/preview`, contentPath: `/api/assets/${assetId}/versions/${id}/content` });
const material = () => ({ ...version(), available: true, assetVersionId: versionId, referenceId: 'ref-immutable', projectId, role: 'product-subject', description: '保留杯身商标' });
const content = { title: '留白主图', palette: '米白', background: '纯白背景', lighting: '柔和侧光', composition: '产品居中', purpose: '平台首图', prompt: '保留产品外形与商标', risks: ['核对杯身文字'] };
const run = (patch: Record<string, unknown> = {}) => ({ id: runId, inputRevision: 1, status: 'succeeded', createdAt: timestamp, finishedAt: timestamp, modelSelection: model.selection, stale: false, errorCode: null, errorMessage: null, output: { summary: '以真实产品为基准', directions: [{ id: directionId, ...content }], warnings: [], conflicts: [] }, ...patch });
const emptyInputs = () => ({ requirements: '', productFacts: '', modelSelection: '', references: [], skill: null });
const readyInputs = () => ({ requirements: '制作平台首图', productFacts: '杯身为红色陶瓷，不可改色', modelSelection: model.selection, references: [{ assetVersionId: versionId, role: 'product-subject', description: '保留杯身商标' }], skill: null });
const workspace = (patch: Record<string, unknown> = {}) => ({ scheme: scheme(), revision: 1, inputRevision: 1, stage: 'requirements', managed: true, legacyDraftPresent: false, inputs: readyInputs(), references: [material()], skill: null, dependencyWarnings: [], selectedDirection: null, runs: [], runsHasMore: false, nextPhaseAvailable: false, ...patch });
type Request = { method: string; url: string; body: any; params: any; config: InternalAxiosRequestConfig };
type Reply = { data: any; status?: number };
const handlers = new Map<string, (request: Request) => Reply | Promise<Reply>>();
let requests: Request[] = [];
let originalAdapter: AxiosRequestConfig['adapter'];
const respond = (method: string, path: string, data: any, status = 200) => handlers.set(`${method} ${path}`, () => ({ data, status }));
const sent = (method: string, path: string) => requests.filter(request => request.method === method && request.url === path);
const page = (items: any[] = [], page = 1, hasMore = false) => ({ items, page, pageSize: 20, hasMore });
const deferred = <T,>() => { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { resolve, reject, promise }; };
const mountedRouters: ReturnType<typeof createMemoryRouter>[] = [];
const creationUrl = (id = schemeId, pid = projectId) => `/create?projectId=${pid}&schemeId=${id}`;
function LocationProbe() { const location = useLocation(); return <output aria-label="当前路由">{location.pathname}{location.search}</output>; }
function mountRouter(initialEntries = ['/create'], initialIndex = initialEntries.length - 1) {
  const router = createMemoryRouter([
    { path: '/create', element: <><Link to="/projects">返回项目管理</Link><CreateStudioPage /><LocationProbe /></> },
    { path: '*', element: <><h1>已离开创作工作区</h1><LocationProbe /></> },
  ], { initialEntries, initialIndex });
  mountedRouters.push(router);
  return { ...render(<RouterProvider router={router} />), router };
}
function mount() { return mountRouter(); }
async function openWorkspace() {
  mount(); await screen.findByRole('option', { name: /杯具项目/ });
  fireEvent.change(screen.getByRole('combobox', { name: '产品项目' }), { target: { value: projectId } });
  await screen.findByRole('option', { name: '主图方案' });
  fireEvent.change(screen.getByRole('combobox', { name: '创作方案' }), { target: { value: schemeId } });
  await screen.findByRole('textbox', { name: '创作需求' });
}
beforeEach(() => {
  requests = []; handlers.clear(); originalAdapter = api.defaults.adapter;
  useUserStore.setState({ userId: owner, token: 'creation-owner', roles: ['operator'], permissions: { canUseWorkspace: true, canUseGallery: true, canUseProductTools: false, canUseProductSuite: false, canUseSharedPresets: false } });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:creation-preview'), revokeObjectURL: vi.fn() }));
  api.defaults.adapter = async config => {
    const request = { method: config.method!, url: config.url!, params: config.params, body: typeof config.data === 'string' ? JSON.parse(config.data) : config.data, config };
    requests.push(request);
    const handler = handlers.get(`${request.method} ${request.url}`);
    if (!handler) throw new Error(`Unexpected fake-adapter request: ${request.method} ${request.url}`);
    const reply = await handler(request);
    const response = { data: reply.data, status: reply.status ?? 200, statusText: '', headers: {}, config };
    if (response.status >= 400) throw new AxiosError('request failed', undefined, config, undefined, response);
    return response;
  };
  respond('get', '/projects', page([project(), project(projectB, '第二项目')]));
  respond('get', '/platforms', { items: [{ id: platformId, name: '电商平台', rules: { 必需: '保持产品真实' }, rulesVersion: 2, isActive: true }] });
  respond('get', '/schemes', { items: [scheme(), scheme(schemeB, '详情方案')] });
  respond('get', '/creation/catalog', { models: [model], configured: true, message: '' });
  respond('get', `/creation/schemes/${schemeId}`, workspace());
  respond('get', `/creation/schemes/${schemeB}`, workspace({ scheme: scheme(schemeB, '详情方案'), inputs: { ...readyInputs(), requirements: '详情专用需求' } }));
  respond('get', `/assets/${assetId}`, { id: assetId, name: '产品原图', description: '', versions: [version(), version(versionB, 2)] });
  respond('get', `/assets/${assetId}/versions/${versionId}/preview`, new Blob(['local'], { type: 'image/png' }));
  respond('get', `/assets/${assetId}/versions/${versionB}/preview`, new Blob(['local'], { type: 'image/png' }));
});
afterEach(() => { vi.useRealTimers(); cleanup(); mountedRouters.splice(0).forEach(router => router.dispose()); api.defaults.adapter = originalAdapter; useUserStore.setState({ userId: null, token: null, roles: [], permissions: null }); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('正式创作：保存与文字策划', () => {
  it('不配置模型也能保存空资料，只向正式工作区提交输入，不提交阶段或旧草稿', async () => {
    respond('get', '/creation/catalog', { models: [], configured: false, message: '未配置规划模型' });
    respond('get', `/creation/schemes/${schemeId}`, workspace({ revision: 0, inputRevision: 0, inputs: emptyInputs(), references: [] }));
    respond('put', `/creation/schemes/${schemeId}`, workspace({ inputs: emptyInputs(), references: [] }));
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].body).toEqual({ revision: 0, name: '主图方案', visibility: 'inherit', platformId, inputs: emptyInputs() });
    expect(screen.getByRole('button', { name: '请求文字策划' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: '规划模型' }).querySelectorAll('option')).toHaveLength(1);
  });

  it('用途语义独立于素材库说明，仅发送具体版本、角色、用途和独立产品事实', async () => {
    respond('put', `/creation/schemes/${schemeId}`, workspace({ revision: 2, inputRevision: 2 }));
    await openWorkspace();
    fireEvent.change(screen.getByRole('combobox', { name: '素材 1 的用途角色' }), { target: { value: 'scene-reference' } });
    fireEvent.change(screen.getByRole('textbox', { name: '素材 1 的本次用途说明' }), { target: { value: '只参考背景，不能作为产品事实' } });
    expect(screen.getByRole('button', { name: '请求文字策划' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].body).toEqual({ revision: 1, name: '主图方案', platformId, visibility: 'inherit', inputs: { ...readyInputs(), references: [{ assetVersionId: versionId, role: 'scene-reference', description: '只参考背景，不能作为产品事实' }] } });
  });

  it('保存的不可用模型不被列表中其他模型静默替换', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ inputs: { ...readyInputs(), modelSelection: 'removed:binding' } }));
    respond('put', `/creation/schemes/${schemeId}`, workspace());
    await openWorkspace(); expect(screen.getByText(/removed:binding/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '请求文字策划' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].body.inputs.modelSelection).toBe('removed:binding');
  });

  it('一次点击只发一个带 UUID 的长文字请求，选择来源明确且试样只是服务端确认的准备边界', async () => {
    const pending = deferred<Reply>(); handlers.set(`post /creation/schemes/${schemeId}/plans`, () => pending.promise);
    await openWorkspace(); const planButton = screen.getByRole('button', { name: '请求文字策划' });
    fireEvent.click(planButton); fireEvent.click(planButton);
    await waitFor(() => expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(1));
    const request = sent('post', `/creation/schemes/${schemeId}/plans`)[0];
    expect(request.body).toEqual({ revision: 1, requestKey: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i) });
    expect(request.config.timeout).toBe(90000);
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    respond('get', `/creation/schemes/${schemeId}`, workspace({ stage: 'directions', runs: [run()] }));
    await act(async () => pending.resolve({ data: run(), status: 200 }));
    await screen.findByRole('heading', { name: '留白主图' });
    respond('post', `/creation/schemes/${schemeId}/direction`, workspace({ revision: 2, stage: 'samples', runs: [run()], selectedDirection: { id: 'selection', runId, directionId, inputRevision: 1, content } }));
    fireEvent.click(screen.getByRole('button', { name: '采用此方向' }));
    await screen.findByRole('heading', { name: '持久图片试样' });
    expect(sent('post', `/creation/schemes/${schemeId}/direction`)[0].body).toEqual({ revision: 1, runId, directionId });
    expect(screen.queryByRole('button', { name: /配置整套|生成整套/ })).not.toBeInTheDocument();
    expect(requests.some(r => /\/generate|\/prompt\/multi-scene/.test(r.url))).toBe(false);
    expect(requests.filter(r => r.method !== 'get').every(r => !('stage' in r.body))).toBe(true);
  });

  it('服务端冲突阻止原样及编辑后采用，来源明确显示', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ stage: 'directions', runs: [run({ output: { summary: '存在冲突', directions: [{ id: directionId, ...content }], warnings: [], conflicts: [{ message: '不能把红杯改为蓝杯', sources: ['product-facts', 'requirements'] }] } })] }));
    await openWorkspace(); await screen.findByText('不能把红杯改为蓝杯');
    expect(screen.getByRole('button', { name: '采用此方向' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '编辑后采用' })).toBeDisabled();
    expect(screen.getByText(/产品事实.*创作需求/)).toBeInTheDocument();
    expect(sent('post', `/creation/schemes/${schemeId}/direction`)).toHaveLength(0);
  });

  it('未知传输失败保留原请求标识，只查询恢复；核对后新请求仍须明确确认', async () => {
    handlers.set(`post /creation/schemes/${schemeId}/plans`, () => { throw new AxiosError('offline', 'ERR_NETWORK'); });
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '请求文字策划' }));
    await screen.findByText(/策划结果尚不确定/);
    const key = sent('post', `/creation/schemes/${schemeId}/plans`)[0].body.requestKey;
    expect(screen.getByText(key)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '发起新的文字策划' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '刷新核对结果' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '发起新的文字策划' })).toBeEnabled());
    expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(1);
    expect(screen.getByText(key)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '发起新的文字策划' }));
    const dialog = screen.getByRole('dialog', { name: '确认新的策划请求' });
    expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: '确认新请求' }));
    await waitFor(() => expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(2));
    expect(sent('post', `/creation/schemes/${schemeId}/plans`)[1].body.requestKey).not.toBe(key);
  });

  it('承接旧草稿必须首次明确勾选，不导入草稿图或假阶段', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ managed: false, legacyDraftPresent: true, revision: 0, inputRevision: 0, inputs: emptyInputs(), references: [], stage: 'requirements' }));
    respond('put', `/creation/schemes/${schemeId}`, workspace({ inputs: emptyInputs(), references: [] }));
    await openWorkspace(); expect(screen.getByRole('button', { name: '保存资料' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /明确承接旧方案/ }));
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].body).toEqual({ revision: 0, name: '主图方案', platformId, visibility: 'inherit', inputs: emptyInputs(), adoptLegacy: true });
  });
});


describe('正式创作：修订、取消与恢复保护', () => {
  it('成功策划不被误报为结果不确定', async () => {
    respond('post', `/creation/schemes/${schemeId}/plans`, run(), 200);
    respond('get', `/creation/schemes/${schemeId}`, workspace());
    await openWorkspace();
    respond('get', `/creation/schemes/${schemeId}`, workspace({ stage: 'directions', runs: [run()] }));
    fireEvent.click(screen.getByRole('button', { name: '请求文字策划' }));
    await screen.findByRole('heading', { name: '留白主图' });
    expect(screen.queryByText(/策划结果尚不确定/)).not.toBeInTheDocument();
  });

  it('编辑后采用发送全部文字字段及原运行和方向 ID，不带伪造阶段或内容 ID', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ stage: 'directions', runs: [run()] }));
    const edited = { ...content, title: '经人工修订', background: '浅灰背景', risks: ['核对杯身文字', '不能改变产品红色'] };
    respond('post', `/creation/schemes/${schemeId}/direction`, workspace({ revision: 2, stage: 'samples', runs: [run()], selectedDirection: { id: 'selected-edited', runId, directionId, inputRevision: 1, content: edited } }));
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '编辑后采用' }));
    const dialog = screen.getByRole('dialog', { name: '编辑方向后采用' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '方向标题' }), { target: { value: edited.title } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '背景' }), { target: { value: edited.background } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '风险（每行一项）' }), { target: { value: edited.risks.join('\n') } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存并采用此方向' }));
    await waitFor(() => expect(sent('post', `/creation/schemes/${schemeId}/direction`)).toHaveLength(1));
    expect(sent('post', `/creation/schemes/${schemeId}/direction`)[0].body).toEqual({ revision: 1, runId, directionId, edited });
    await screen.findByRole('heading', { name: '持久图片试样' });
  });

  it('脏输入切换必须确认，取消保持原稿和焦点；接受后才请求另一个方案', async () => {
    await openWorkspace(); fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '尚未保存的重点' } });
    const selector = screen.getByRole('combobox', { name: '创作方案' }); selector.focus();
    fireEvent.change(selector, { target: { value: schemeB } });
    let dialog = screen.getByRole('dialog', { name: '放弃未保存的修改？' });
    expect(sent('get', `/creation/schemes/${schemeB}`)).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: '继续编辑' }));
    expect(screen.getByRole('textbox', { name: '创作需求' })).toHaveValue('尚未保存的重点');
    await waitFor(() => expect(selector).toHaveFocus());
    fireEvent.change(selector, { target: { value: schemeB } });
    dialog = screen.getByRole('dialog', { name: '放弃未保存的修改？' });
    fireEvent.click(within(dialog).getByRole('button', { name: '放弃修改并继续' }));
    await screen.findByDisplayValue('详情专用需求');
    expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(0);
  });

  it('方案 A→B→A 中迟到的保存与请求不能污染再次打开的 A', async () => {
    const pending = deferred<Reply>(); handlers.set(`put /creation/schemes/${schemeId}`, () => pending.promise);
    await openWorkspace(); fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '旧请求修改' } });
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    const request = sent('put', `/creation/schemes/${schemeId}`)[0];
    fireEvent.change(screen.getByRole('combobox', { name: '创作方案' }), { target: { value: schemeB } });
    fireEvent.click(within(screen.getByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '放弃修改并继续' }));
    await screen.findByDisplayValue('详情专用需求');
    expect(request.config.signal?.aborted).toBe(true);
    fireEvent.change(screen.getByRole('combobox', { name: '创作方案' }), { target: { value: schemeId } });
    await screen.findByDisplayValue('制作平台首图');
    await act(async () => pending.resolve({ data: workspace({ revision: 20, inputs: { ...readyInputs(), requirements: '迟到的旧请求修改' } }) }));
    expect(screen.getByRole('textbox', { name: '创作需求' })).toHaveValue('制作平台首图');
    expect(screen.queryByText(/工作区修订 20/)).not.toBeInTheDocument();
  });

  it.each(['token', 'roles'] as const)('同用户的 %s 切换也中止旧策划，不自动重发或复用旧身份快照', async field => {
    const pending = deferred<Reply>(); handlers.set(`post /creation/schemes/${schemeId}/plans`, () => pending.promise);
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '请求文字策划' }));
    await waitFor(() => expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(1));
    const request = sent('post', `/creation/schemes/${schemeId}/plans`)[0];
    act(() => { if (field === 'token') useUserStore.setState({ token: 'new-session' }); else useUserStore.setState({ roles: ['admin'] }); });
    expect(request.config.signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ data: run() }));
    expect(screen.queryByRole('heading', { name: '留白主图' })).not.toBeInTheDocument();
    expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(1);
  });

  it('409 保存冲突保持原稿并禁止重试覆盖，刷新仍需明确放弃', async () => {
    respond('put', `/creation/schemes/${schemeId}`, { error: 'Revision conflict' }, 409);
    await openWorkspace(); fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '我的未保存需求' } });
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await screen.findByText(/版本冲突或输入已过期/);
    expect(screen.getByRole('textbox', { name: '创作需求' })).toHaveValue('我的未保存需求');
    expect(screen.getByRole('button', { name: '保存资料' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '请求文字策划' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '刷新工作区' }));
    expect(screen.getByRole('dialog', { name: '放弃未保存的修改？' })).toBeInTheDocument();
    expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1);
  });

  it('重新打开恢复进行中的策划且只轮询 GET，完成阶段来自服务端', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ runs: [run({ status: 'running', output: null, finishedAt: null })] }));
    await openWorkspace(); await screen.findByText(/服务器正在策划/);
    expect(screen.getByRole('button', { name: '请求文字策划' })).toBeDisabled();
    vi.useFakeTimers();
    // The existing timer was created with real timers; explicit refresh creates the polling timer in this clock.
    fireEvent.click(screen.getByRole('button', { name: '刷新工作区' }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    respond('get', `/creation/schemes/${schemeId}`, workspace({ stage: 'directions', runs: [run()] }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2600); });
    vi.useRealTimers();
    await screen.findByRole('heading', { name: '留白主图' });
    expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(0);
    expect(screen.getByLabelText('服务端创作阶段').querySelector('[aria-current="step"]')).toHaveTextContent('文字方向');
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('仅有场景参考的已保存输入不能请求策划，历史过期结果不可采用', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ inputs: { ...readyInputs(), references: [{ assetVersionId: versionId, role: 'scene-reference', description: '' }] }, runs: [run({ stale: true })] }));
    await openWorkspace(); expect(screen.getByRole('button', { name: '请求文字策划' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '采用此方向' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '编辑后采用' })).toBeDisabled();
  });
});

const asset = () => ({ id: assetId, name: '产品原图', description: '库内备注', visibility: 'private', ownerId: owner, createdById: owner, projectId, schemeId: null, createdAt: timestamp, updatedAt: timestamp, versions: [version(versionB, 2)] });
const rules = { applicability: ['适用于杯具'], inputRequirements: ['提供主体图'], planningMethod: ['对齐平台规范'], productPreservation: ['绝不能修改商标'], generationStrategy: ['只规划文字'], refinementStrategy: ['后续人工复核'], checklist: ['核对真实红色'], outputStructure: ['输出方向卡'] };
const personalVersion = (id = skillVersion, number = 1) => ({ id, skillId, number, name: '杯具个人规则', description: '只读规则', document: rules, createdById: owner, createdAt: timestamp });

describe('正式创作：真实且有界的项目、素材与个人规则选择', () => {
  it('通过真实项目、平台和方案创建 API 建立工作区，不携带旧草稿、阶段或所有者', async () => {
    respond('get', '/projects', page()); respond('get', '/schemes', { items: [] });
    respond('post', '/projects', project(), 201); respond('post', '/schemes', scheme(), 201);
    mount(); fireEvent.click(screen.getByRole('button', { name: '新建项目' }));
    let dialog = screen.getByRole('dialog', { name: '新建产品项目' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '产品 SKU' }), { target: { value: 'CUP-1' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '项目名称' }), { target: { value: '杯具项目' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建项目' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent('post', '/projects')[0].body).toEqual({ sku: 'CUP-1', name: '杯具项目', description: '', visibility: 'private' });
    fireEvent.click(screen.getByRole('button', { name: '新建方案' }));
    dialog = screen.getByRole('dialog', { name: '新建创作方案' });
    expect(within(dialog).getByRole('button', { name: '创建方案' })).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('textbox', { name: '方案名称' }), { target: { value: '主图方案' } });
    fireEvent.change(within(dialog).getByRole('combobox', { name: '方案平台' }), { target: { value: platformId } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建方案' }));
    await screen.findByRole('textbox', { name: '创作需求' });
    expect(sent('post', '/schemes')[0].body).toEqual({ projectId, name: '主图方案', platformId, visibility: 'inherit' });
    expect(sent('get', `/creation/schemes/${schemeId}`)).toHaveLength(1);
  });

  it('素材搜索分页、预览和版本选择使用正式资产 API，新增用途默认主体且可改为细节', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ inputs: { ...readyInputs(), references: [] }, references: [] }));
    respond('get', '/assets', page([asset()], 1, true));
    respond('put', `/creation/schemes/${schemeId}`, workspace());
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '选择正式素材' }));
    const dialog = screen.getByRole('dialog', { name: '选择正式素材版本' });
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看版本与预览：产品原图' }));
    await within(dialog).findByRole('option', { name: /版本 2/ });
    expect(within(dialog).getByRole('combobox', { name: '本次用途角色' })).toHaveValue('product-subject');
    fireEvent.change(within(dialog).getByRole('textbox', { name: '搜索素材' }), { target: { value: ' 杯具 ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '搜索' }));
    await waitFor(() => expect(sent('get', '/assets').at(-1)?.params).toEqual({ page: 1, pageSize: 20, search: '杯具' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '下一页素材' }));
    await waitFor(() => expect(sent('get', '/assets').at(-1)?.params).toEqual({ page: 2, pageSize: 20, search: '杯具' }));
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看版本与预览：产品原图' }));
    await within(dialog).findByRole('option', { name: /版本 2/ });
    fireEvent.change(within(dialog).getByRole('combobox', { name: '产品原图的素材版本' }), { target: { value: versionB } });
    fireEvent.change(within(dialog).getByRole('combobox', { name: '本次用途角色' }), { target: { value: 'product-detail' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '本次用途说明' }), { target: { value: '仅用于杯把细节' } });
    await waitFor(() => expect(sent('get', `/assets/${assetId}/versions/${versionB}/preview`).length).toBeGreaterThan(0));
    fireEvent.click(within(dialog).getByRole('button', { name: '引用此版本' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].body.inputs.references).toEqual([{ assetVersionId: versionB, role: 'product-detail', description: '仅用于杯把细节' }]);
    expect(sent('get', `/assets/${assetId}/versions/${versionB}/preview`)[0].config.headers.get('Authorization')).toBe('Bearer creation-owner');
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });

  it('无模型也能通过真正 multipart 上传并引用，5 MiB 上限在发送前阻止', async () => {
    respond('get', '/creation/catalog', { models: [], configured: false, message: '' }); respond('get', '/assets', page());
    respond('get', `/creation/schemes/${schemeId}`, workspace({ inputs: emptyInputs(), references: [] }));
    respond('post', '/assets', { ...asset(), versions: [version()] }, 201); respond('put', `/creation/schemes/${schemeId}`, workspace({ inputs: emptyInputs(), references: [] }));
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '选择正式素材' }));
    const dialog = screen.getByRole('dialog', { name: '选择正式素材版本' });
    const large = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'too-large.png', { type: 'image/png' });
    fireEvent.change(within(dialog).getByLabelText('上传图片文件'), { target: { files: [large] } });
    fireEvent.click(within(dialog).getByRole('button', { name: '上传并引用' }));
    expect(await within(dialog).findByText(/不能超过 5 MiB/)).toBeInTheDocument(); expect(sent('post', '/assets')).toHaveLength(0);
    const file = new File(['local-fixture'], 'cup.png', { type: 'image/png' });
    fireEvent.change(within(dialog).getByLabelText('上传图片文件'), { target: { files: [file] } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '上传素材名称' }), { target: { value: '产品原图' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '本次用途说明' }), { target: { value: '作为真实主体' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '上传并引用' }));
    await waitFor(() => expect(sent('post', '/assets')).toHaveLength(1));
    const form = sent('post', '/assets')[0].body;
    expect(form).toBeInstanceOf(FormData); expect(form.get('file')).toBe(file); expect(form.get('projectId')).toBe(projectId); expect(form.get('visibility')).toBe('private');
    expect([...form.keys()].sort()).toEqual(['description', 'file', 'name', 'projectId', 'visibility']);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].body.inputs.references).toEqual([{ assetVersionId: versionId, role: 'product-subject', description: '作为真实主体' }]);
  });

  it('上传未完成关闭选择器会中止客户端等待，迟到成功不能添加引用', async () => {
    const pending = deferred<Reply>(); handlers.set('post /assets', () => pending.promise); respond('get', '/assets', page());
    respond('get', `/creation/schemes/${schemeId}`, workspace({ inputs: emptyInputs(), references: [] }));
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '选择正式素材' }));
    const dialog = screen.getByRole('dialog', { name: '选择正式素材版本' });
    fireEvent.change(within(dialog).getByLabelText('上传图片文件'), { target: { files: [new File(['local'], 'cup.png', { type: 'image/png' })] } });
    fireEvent.click(within(dialog).getByRole('button', { name: '上传并引用' }));
    await waitFor(() => expect(sent('post', '/assets')).toHaveLength(1));
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape', keyCode: 27 });
    const confirm = screen.getByRole('dialog', { name: '放弃未保存的修改？' });
    fireEvent.click(within(confirm).getByRole('button', { name: '放弃修改并继续' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent('post', '/assets')[0].config.signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ data: { ...asset(), versions: [version()] } }));
    expect(screen.queryByRole('combobox', { name: '素材 1 的用途角色' })).not.toBeInTheDocument();
  });

  it('个人规则只读取服务器 owner/admin 授权列表、明确的版本和可检查规则，保存仅 Skill/version ID', async () => {
    respond('get', '/skills', page([{ id: skillId, ownerId: owner, name: '杯具个人规则', description: '只读规则' }]));
    respond('get', `/skills/${skillId}/versions`, page([personalVersion()]));
    respond('get', `/skills/${skillId}/versions/${skillVersion}`, personalVersion());
    respond('put', `/creation/schemes/${schemeId}`, workspace());
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '选择个人规则' }));
    const dialog = screen.getByRole('dialog', { name: '选择个人规则版本' });
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看版本：杯具个人规则' }));
    await within(dialog).findByText('绝不能修改商标');
    fireEvent.click(within(dialog).getByRole('button', { name: '使用此规则版本' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByText('绝不能修改商标')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看本次规则' }));
    expect(within(screen.getByRole('dialog', { name: '本次个人规则' })).getByText('绝不能修改商标')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭规则查看' }));
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    expect(sent('get', '/skills')[0].params).toEqual({ page: 1, pageSize: 20, archived: 'exclude' });
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].body.inputs.skill).toEqual({ skillId, versionId: skillVersion });
    expect(requests.some(r => r.url.includes('preferences') || r.params?.ownerId)).toBe(false);
  });

  it('个人规则无法读取时不渲染旧快照规则，允许明确清除引用后保存', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ inputs: { ...readyInputs(), skill: { skillId, versionId: skillVersion } }, skill: { skillId, versionId: skillVersion, available: false } }));
    respond('put', `/creation/schemes/${schemeId}`, workspace());
    await openWorkspace(); expect(screen.getByText(/该个人规则当前不可读取/)).toBeInTheDocument();
    expect(screen.queryByText('绝不能修改商标')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '移除个人规则' }));
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].body.inputs.skill).toBeNull();
  });
});

describe('正式创作：历史快照与边界回归', () => {
  it('分页读取历史并检查本次输入快照，不读取被遮蔽的个人规则；当前记录可回看并采用', async () => {
    const snapshot = { schemaVersion: 1, schemeId, inputRevision: 1, project: { id: projectId, sku: 'CUP-1', name: '杯具项目', revision: 1, productRules: { 实物: '红杯' } }, platform: { id: platformId, name: '电商平台', rulesVersion: 2, rules: { 背景: '白色' } }, inputs: readyInputs(), materials: [material()], skill: { skillId, versionId: skillVersion, available: false }, precedence: ['不得覆盖产品事实'], model: { selection: model.selection, provider: model.provider, model: model.model } };
    respond('get', `/creation/schemes/${schemeId}/plans`, { items: [run()], page: 1, pageSize: 10, hasMore: true });
    respond('get', `/creation/schemes/${schemeId}/plans/${runId}`, { run: run(), snapshot });
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '策划历史与快照' }));
    const dialog = screen.getByRole('dialog', { name: '策划历史与输入快照' });
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看输入快照' }));
    await within(dialog).findByText('不得覆盖产品事实');
    expect(within(dialog).getByText(/该次个人规则快照不可读取/)).toBeInTheDocument();
    expect(within(dialog).queryByText('绝不能修改商标')).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '回看此策划记录' }));
    await screen.findByRole('heading', { name: '留白主图' });
    expect(screen.getByRole('button', { name: '采用此方向' })).toBeEnabled();
    expect(sent('get', `/creation/schemes/${schemeId}/plans`)[0].params).toEqual({ page: 1, pageSize: 10 });
    fireEvent.click(screen.getByRole('button', { name: '策划历史与快照' }));
    const nextDialog = screen.getByRole('dialog', { name: '策划历史与输入快照' });
    await within(nextDialog).findByRole('button', { name: '查看输入快照' });
    fireEvent.click(within(nextDialog).getByRole('button', { name: '下一页历史' }));
    await waitFor(() => expect(sent('get', `/creation/schemes/${schemeId}/plans`).at(-1)?.params).toEqual({ page: 2, pageSize: 10 }));
    expect(requests.some(r => r.url.includes('/skills/'))).toBe(false);
  });

  it('同一素材版本不能重复引用，8 份上限阻止继续增加', async () => {
    respond('get', '/assets', page([asset()]));
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '选择正式素材' }));
    const dialog = screen.getByRole('dialog', { name: '选择正式素材版本' });
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看版本与预览：产品原图' }));
    await within(dialog).findByRole('option', { name: /版本 1/ });
    fireEvent.change(within(dialog).getByRole('combobox', { name: '产品原图的素材版本' }), { target: { value: versionId } });
    expect(within(dialog).getByRole('button', { name: '引用此版本' })).toBeDisabled();
    expect(within(dialog).getByText(/此版本已引用/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭素材选择器' }));
    const references = Array.from({ length: 8 }, (_, i) => ({ assetVersionId: `60000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, role: 'product-subject', description: '' }));
    respond('get', `/creation/schemes/${schemeId}`, workspace({ inputs: { ...readyInputs(), references }, references: [] }));
    fireEvent.click(screen.getByRole('button', { name: '刷新工作区' }));
    await screen.findByRole('combobox', { name: '素材 8 的用途角色' });
    expect(screen.getByRole('button', { name: '选择正式素材' })).toBeDisabled();
  });

  it('刷新模型目录失败后禁止用旧目录发起请求，仍允许保留原绑定保存', async () => {
    await openWorkspace(); expect(screen.getByRole('button', { name: '请求文字策划' })).toBeEnabled();
    respond('get', '/creation/catalog', { error: 'unavailable' }, 503);
    fireEvent.click(screen.getByRole('button', { name: '刷新模型目录' }));
    await screen.findByText(/暂时无法读取/);
    expect(screen.getByRole('button', { name: '请求文字策划' })).toBeDisabled();
    expect(screen.getByText(/已保存的模型不可用/)).toHaveTextContent(model.selection);
  });

  it('确认放弃后打开新建对话框再取消，不留下失去保护的原脏稿', async () => {
    await openWorkspace(); fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '应丢弃的内容' } });
    fireEvent.click(screen.getByRole('button', { name: '新建方案' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '放弃修改并继续' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '新建创作方案' })).getByRole('button', { name: '取消' }));
    await screen.findByRole('textbox', { name: '创作需求' });
    expect(screen.getByRole('textbox', { name: '创作需求' })).toHaveValue('制作平台首图');
  });

  it('保存回执将规则标为不可读后必须清除临时已选规则副本', async () => {
    respond('get', '/skills', page([{ id: skillId, ownerId: owner, name: '杯具个人规则', description: '' }]));
    respond('get', `/skills/${skillId}/versions`, page([personalVersion()])); respond('get', `/skills/${skillId}/versions/${skillVersion}`, personalVersion());
    respond('put', `/creation/schemes/${schemeId}`, workspace({ inputs: { ...readyInputs(), skill: { skillId, versionId: skillVersion } }, skill: { skillId, versionId: skillVersion, available: false } }));
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '选择个人规则' }));
    const dialog = screen.getByRole('dialog', { name: '选择个人规则版本' });
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看版本：杯具个人规则' }));
    await within(dialog).findByText('绝不能修改商标');
    fireEvent.click(within(dialog).getByRole('button', { name: '使用此规则版本' }));
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await screen.findByText(/该个人规则当前不可读取/);
    expect(screen.queryByText('绝不能修改商标')).not.toBeInTheDocument();
  });
});


describe('正式创作：权限撤回与异步极限', () => {
  it('不可用素材显示安全占位、不请求详情或图片，阻止策划并允许移除', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ references: [{ ...material(), available: false, name: '不可用素材', mime: '', contentPath: '', previewPath: '', checksum: '', width: 0, height: 0, bytes: 0 }], dependencyWarnings: ['A selected material is unavailable or its scope changed'] }));
    await openWorkspace(); expect(screen.getByText('不可用素材')).toBeInTheDocument();
    expect(screen.getByText(/素材已不可用或访问范围发生变化/)).toBeInTheDocument();
    expect(requests.filter(request => request.url.startsWith('/assets/'))).toHaveLength(0);
    expect(screen.getByRole('button', { name: '请求文字策划' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '移除素材 1' }));
    expect(screen.queryByRole('combobox', { name: '素材 1 的用途角色' })).not.toBeInTheDocument();
  });

  it('刷新失权时清掉旧的私有资料与方向卡，不能继续以旧页面操作', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ runs: [run()] }));
    await openWorkspace(); await screen.findByRole('heading', { name: '留白主图' });
    respond('get', `/creation/schemes/${schemeId}`, { error: 'access lost' }, 403);
    fireEvent.click(screen.getByRole('button', { name: '刷新工作区' }));
    await screen.findByText(/当前账号无权访问/);
    expect(screen.queryByRole('textbox', { name: '产品事实' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '留白主图' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '采用此方向' })).not.toBeInTheDocument();
  });

  it('快速项目 A→B→A 同一批更新也撤销旧列表，不能复活迟到方案', async () => {
    const old = deferred<Reply>(); let calls = 0;
    handlers.set('get /schemes', () => { calls++; return calls === 1 ? old.promise : { data: { items: [scheme()] } }; });
    mount(); await screen.findByRole('option', { name: /杯具项目/ });
    fireEvent.change(screen.getByRole('combobox', { name: '产品项目' }), { target: { value: projectId } });
    await waitFor(() => expect(sent('get', '/schemes')).toHaveLength(1));
    const request = sent('get', '/schemes')[0];
    act(() => { const selector = screen.getByRole('combobox', { name: '产品项目' }); fireEvent.change(selector, { target: { value: projectB } }); fireEvent.change(selector, { target: { value: projectId } }); });
    expect(request.config.signal?.aborted).toBe(true);
    await screen.findByRole('option', { name: '主图方案' });
    await act(async () => old.resolve({ data: { items: [scheme(schemeB, '迟到旧列表')] } }));
    expect(screen.queryByRole('option', { name: '迟到旧列表' })).not.toBeInTheDocument();
  });

  it('长 POST 尚在等待时主动刷新发现运行并持续 GET 轮询，不伪造阶段或重发', async () => {
    const pending = deferred<Reply>(); handlers.set(`post /creation/schemes/${schemeId}/plans`, () => pending.promise);
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '请求文字策划' }));
    await waitFor(() => expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(1));
    vi.useFakeTimers();
    respond('get', `/creation/schemes/${schemeId}`, workspace({ revision: 2, stage: 'requirements', runs: [run({ status: 'running', output: null, finishedAt: null })] }));
    fireEvent.click(screen.getByRole('button', { name: '刷新工作区' }));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const reads = sent('get', `/creation/schemes/${schemeId}`).length;
    await act(async () => { await vi.advanceTimersByTimeAsync(2700); });
    vi.useRealTimers();
    expect(sent('get', `/creation/schemes/${schemeId}`).length).toBeGreaterThan(reads);
    expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(1);
    expect(screen.getByLabelText('服务端创作阶段').querySelector('[aria-current="step"]')).toHaveTextContent('需求与资料');
    respond('get', `/creation/schemes/${schemeId}`, workspace({ revision: 3, stage: 'directions', runs: [run()] }));
    await act(async () => pending.resolve({ data: run(), status: 200 }));
    await screen.findByRole('heading', { name: '留白主图' });
  });

  it('有修改的方向编辑器 Escape 只打开一层确认，取消确认后可以继续编辑', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ runs: [run()] }));
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '编辑后采用' }));
    let dialog = screen.getByRole('dialog', { name: '编辑方向后采用' });
    const title = within(dialog).getByRole('textbox', { name: '方向标题' });
    await waitFor(() => expect(title).toHaveFocus());
    fireEvent.change(title, { target: { value: '保留此编辑' } });
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape', keyCode: 27 });
    const confirm = screen.getByRole('dialog', { name: '放弃未保存的修改？' });
    fireEvent.click(within(confirm).getByRole('button', { name: '继续编辑' }));
    dialog = screen.getByRole('dialog', { name: '编辑方向后采用' });
    expect(within(dialog).getByRole('textbox', { name: '方向标题' })).toHaveValue('保留此编辑');
    expect(sent('post', `/creation/schemes/${schemeId}/direction`)).toHaveLength(0);
  });
});


describe('正式创作：链接恢复与内容校验', () => {
  it('重新打开明确项目和方案的链接即 GET 恢复运行，忽略任何用户指定 stage', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ stage: 'requirements', runs: [run({ status: 'running', output: null, finishedAt: null })] }));
    mountRouter([`${creationUrl()}&stage=results`]);
    await screen.findByText(/服务器正在策划/);
    expect(sent('get', `/creation/schemes/${schemeId}`)).toHaveLength(1);
    expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(0);
    expect(screen.getByLabelText('服务端创作阶段').querySelector('[aria-current="step"]')).toHaveTextContent('需求与资料');
  });

  it('方向编辑不允许空必填背景或超过 8 项风险通过前端发往服务端', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ runs: [run()] }));
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '编辑后采用' }));
    const dialog = screen.getByRole('dialog', { name: '编辑方向后采用' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '背景' }), { target: { value: '  ' } });
    expect(within(dialog).getByRole('button', { name: '保存并采用此方向' })).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('textbox', { name: '背景' }), { target: { value: '浅灰' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '风险（每行一项）' }), { target: { value: Array.from({ length: 9 }, (_, i) => `风险 ${i}`).join('\n') } });
    expect(within(dialog).getByRole('button', { name: '保存并采用此方向' })).toBeDisabled();
    expect(sent('post', `/creation/schemes/${schemeId}/direction`)).toHaveLength(0);
  });
});


describe('正式创作：离开与请求前保护', () => {
  it('页面内导航链接离开也必须先确认丢弃，取消不会离开或提交', async () => {

    mountRouter([creationUrl()]);
    await screen.findByRole('textbox', { name: '创作需求' });
    fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '不能意外丢弃' } });
    fireEvent.click(screen.getByRole('link', { name: '返回项目管理' }));
    const dialog = screen.getByRole('dialog', { name: '放弃未保存的修改？' });
    fireEvent.click(within(dialog).getByRole('button', { name: '继续编辑' }));
    expect(screen.getByLabelText('当前路由')).toHaveTextContent('/create');
    expect(screen.getByRole('textbox', { name: '创作需求' })).toHaveValue('不能意外丢弃');
    expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(0);
  });

  it('没有有效会话时既不读取项目也不请求规划目录', () => {
    useUserStore.setState({ userId: null, token: null, roles: [], permissions: null }); mount();
    expect(screen.getByRole('heading', { name: '请先登录' })).toBeInTheDocument();
    expect(requests).toHaveLength(0);
  });

  it('无法生成安全幂等标识时不提交规划，也不把界面卡在提交中', async () => {
    await openWorkspace(); vi.spyOn(crypto, 'randomUUID').mockImplementation(() => { throw new Error('unavailable'); });
    fireEvent.click(screen.getByRole('button', { name: '请求文字策划' }));
    expect(await screen.findByText(/无法生成安全的请求标识/)).toBeInTheDocument();
    expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(0);
    expect(screen.getByRole('button', { name: '保存资料' })).toBeEnabled();
  });
});


it('失权 GET 后迟到的旧策划回执不能重新显示私有工作区，显式刷新仍能重新授权读取', async () => {
  const pending = deferred<Reply>(); handlers.set(`post /creation/schemes/${schemeId}/plans`, () => pending.promise);
  await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '请求文字策划' }));
  await waitFor(() => expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(1));
  respond('get', `/creation/schemes/${schemeId}`, { error: 'permission revoked' }, 403);
  fireEvent.click(screen.getByRole('button', { name: '刷新工作区' }));
  await screen.findByText(/当前账号无权访问/);
  expect(sent('post', `/creation/schemes/${schemeId}/plans`)[0].config.signal?.aborted).toBe(true);
  respond('get', `/creation/schemes/${schemeId}`, workspace({ runs: [run()] }));
  await act(async () => pending.resolve({ data: run(), status: 200 }));
  expect(screen.queryByRole('heading', { name: '留白主图' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '刷新工作区' }));
  await screen.findByRole('heading', { name: '留白主图' });
});


describe('正式创作：真实 data router 离开保护', () => {
  it.each([['后退', -1, ['/projects', creationUrl()], 1], ['前进', 1, [creationUrl(), '/projects'], 0]] as const)('真实 history POP %s 可取消；只有明确确认才离开', async (_label, delta, entries, initialIndex) => {
    const { router } = mountRouter([...entries], initialIndex);
    await screen.findByRole('textbox', { name: '创作需求' });
    fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '保留 POP 前的需求' } });
    await act(async () => { await router.navigate(delta); });
    let dialog = await screen.findByRole('dialog', { name: '放弃未保存的修改？' });
    expect(router.state.location.pathname + router.state.location.search).toBe(creationUrl());
    expect(screen.getAllByRole('dialog', { name: '放弃未保存的修改？' })).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: '继续编辑' }));
    expect(screen.getByRole('textbox', { name: '创作需求' })).toHaveValue('保留 POP 前的需求');
    expect(screen.getByRole('combobox', { name: '创作方案' })).toHaveValue(schemeId);
    expect(useUserStore.getState().token).toBe('creation-owner');
    await act(async () => { await router.navigate(delta); });
    dialog = await screen.findByRole('dialog', { name: '放弃未保存的修改？' });
    fireEvent.click(within(dialog).getByRole('button', { name: '放弃修改并继续' }));
    await screen.findByRole('heading', { name: '已离开创作工作区' });
    expect(router.state.location.pathname).toBe('/projects');
    expect(router.state.historyAction).toBe('POP');
    expect(requests.filter(r => r.method !== 'get')).toHaveLength(0);
  });

  it.each([false, true])('程序化导航 replace=%s 也使用单一确认，取消不改变 URL 或草稿', async replace => {
    const { router } = mountRouter([creationUrl()]);
    await screen.findByRole('textbox', { name: '创作需求' });
    fireEvent.change(screen.getByRole('textbox', { name: '产品事实' }), { target: { value: '未保存的真实产品事实' } });
    await act(async () => { await router.navigate('/projects', { replace }); });
    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的修改？' });
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape', keyCode: 27 });
    expect(router.state.location.pathname + router.state.location.search).toBe(creationUrl());
    expect(screen.getByRole('textbox', { name: '产品事实' })).toHaveValue('未保存的真实产品事实');
    await act(async () => { await router.navigate('/projects', { replace }); });
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '放弃修改并继续' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
    expect(router.state.historyAction).toBe(replace ? 'REPLACE' : 'PUSH');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('同路径方案查询切换在确认前不读取新方案，确认后 URL 与正式输入同步', async () => {
    const { router } = mountRouter([creationUrl()]);
    await screen.findByRole('textbox', { name: '创作需求' });
    fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '原方案尚未保存' } });
    await act(async () => { await router.navigate(creationUrl(schemeB)); });
    let dialog = await screen.findByRole('dialog', { name: '放弃未保存的修改？' });
    expect(sent('get', `/creation/schemes/${schemeB}`)).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: '继续编辑' }));
    expect(router.state.location.search).toBe(new URL(creationUrl(), 'http://local.test').search);
    expect(screen.getByRole('textbox', { name: '创作需求' })).toHaveValue('原方案尚未保存');
    await act(async () => { await router.navigate(creationUrl(schemeB)); });
    dialog = await screen.findByRole('dialog', { name: '放弃未保存的修改？' });
    fireEvent.click(within(dialog).getByRole('button', { name: '放弃修改并继续' }));
    await screen.findByDisplayValue('详情专用需求');
    expect(screen.getByRole('combobox', { name: '创作方案' })).toHaveValue(schemeB);
    expect(router.state.location.search).toBe(new URL(creationUrl(schemeB), 'http://local.test').search);
    expect(sent('get', `/creation/schemes/${schemeB}`)).toHaveLength(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('已确认的内部选择先清除 dirty，不被 router 二次拦截', async () => {
    const { router } = mountRouter([creationUrl()]);
    await screen.findByRole('textbox', { name: '创作需求' });
    fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '准备丢弃' } });
    fireEvent.change(screen.getByRole('combobox', { name: '创作方案' }), { target: { value: schemeB } });
    fireEvent.click(within(screen.getByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '放弃修改并继续' }));
    await screen.findByDisplayValue('详情专用需求');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(router.state.location.pathname + router.state.location.search).toBe(creationUrl(schemeB));
    expect([...router.state.blockers.values()].some(blocker => blocker.state === 'blocked')).toBe(false);
  });

  it('仅方向编辑脏也阻止程序化离开，取消保留编辑器和原样未提交的内容', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ runs: [run()] }));
    const { router } = mountRouter([creationUrl()]);
    await screen.findByRole('button', { name: '编辑后采用' });
    fireEvent.click(screen.getByRole('button', { name: '编辑后采用' }));
    let editor = screen.getByRole('dialog', { name: '编辑方向后采用' });
    const title = within(editor).getByRole('textbox', { name: '方向标题' });
    title.focus(); fireEvent.change(title, { target: { value: '未采用的新标题' } });
    await act(async () => { await router.navigate('/projects'); });
    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的修改？' });
    fireEvent.click(within(dialog).getByRole('button', { name: '继续编辑' }));
    editor = screen.getByRole('dialog', { name: '编辑方向后采用' });
    expect(within(editor).getByRole('textbox', { name: '方向标题' })).toHaveValue('未采用的新标题');
    await waitFor(() => expect(title).toHaveFocus());
    expect(router.state.location.pathname + router.state.location.search).toBe(creationUrl());
    expect(sent('post', `/creation/schemes/${schemeId}/direction`)).toHaveLength(0);
    await act(async () => { await router.navigate('/projects'); });
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '放弃修改并继续' }));
    await screen.findByRole('heading', { name: '已离开创作工作区' });
  });

  it('查询导航 A→B→A 不会复活离开前仍在等待的保存', async () => {
    const pending = deferred<Reply>(); handlers.set(`put /creation/schemes/${schemeId}`, () => pending.promise);
    const { router } = mountRouter([creationUrl()]);
    await screen.findByRole('textbox', { name: '创作需求' });
    fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '旧等待中的修改' } });
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    await act(async () => { await router.navigate(creationUrl(schemeB)); });
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '放弃修改并继续' }));
    await screen.findByDisplayValue('详情专用需求');
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].config.signal?.aborted).toBe(true);
    await act(async () => { await router.navigate(creationUrl()); });
    await screen.findByDisplayValue('制作平台首图');
    await act(async () => pending.resolve({ data: workspace({ revision: 99, inputs: { ...readyInputs(), requirements: '绝不应复活' } }) }));
    expect(screen.getByRole('textbox', { name: '创作需求' })).toHaveValue('制作平台首图');
    expect(screen.queryByText(/工作区修订 99/)).not.toBeInTheDocument();
  });

  it('项目和方案 ID 未变但查询串改变，确认丢弃后也不能留下一份失去保护的旧稿', async () => {
    const { router } = mountRouter([creationUrl()]);
    await screen.findByRole('textbox', { name: '创作需求' });
    fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '要明确丢弃的输入' } });
    await act(async () => { await router.navigate(`/create?project=${projectId}&schemeId=${schemeId}`); });
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '放弃修改并继续' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: '创作需求' })).toHaveValue('制作平台首图'));
  });

  it.each(['logout', 'permission', 'token', 'roles'] as const)('%s 变化与导航同一批发生时，不可用旧会话 dirty 阻止安全跳转', async change => {
    const { router } = mountRouter([creationUrl()]);
    await screen.findByRole('textbox', { name: '创作需求' });
    fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '旧会话私有输入' } });
    await act(async () => {
      if (change === 'logout') useUserStore.getState().logout();
      if (change === 'permission') useUserStore.setState({ permissions: { ...useUserStore.getState().permissions!, canUseWorkspace: false } });
      if (change === 'token') useUserStore.setState({ token: 'new-owner-session' });
      if (change === 'roles') useUserStore.setState({ roles: ['reviewer'] });
      await router.navigate('/login');
    });
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('旧会话私有输入')).not.toBeInTheDocument();
  });

  it('已经弹出路由确认时注销仍可跳转登录，不执行被取消的旧离开意图', async () => {
    const { router } = mountRouter([creationUrl()]);
    await screen.findByRole('textbox', { name: '创作需求' });
    fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '注销前的未保存输入' } });
    await act(async () => { await router.navigate('/projects'); });
    await screen.findByRole('dialog', { name: '放弃未保存的修改？' });
    await act(async () => { useUserStore.getState().logout(); await router.navigate('/login'); });
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('正在确认离开时保存回执报告失权，撤回旧草稿与确认，之后允许离开', async () => {
    const pending = deferred<Reply>(); handlers.set(`put /creation/schemes/${schemeId}`, () => pending.promise);
    const { router } = mountRouter([creationUrl()]);
    await screen.findByRole('textbox', { name: '创作需求' });
    fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '权限即将撤回' } });
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    await act(async () => { await router.navigate('/projects'); });
    await screen.findByRole('dialog', { name: '放弃未保存的修改？' });
    await act(async () => pending.resolve({ status: 403, data: { error: 'Permission revoked' } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByDisplayValue('权限即将撤回')).not.toBeInTheDocument();
    // Losing access cancels the old navigation; it is not implicit approval to proceed to it.
    expect(router.state.location.pathname).toBe('/create');
    await act(async () => { await router.navigate('/projects'); });
    expect(router.state.location.pathname).toBe('/projects');
  });

  it('链接导航只有一次确认，没有旧 anchor capture 的第二条拦截路径', async () => {
    const { router } = mountRouter([creationUrl()]);
    await screen.findByRole('textbox', { name: '创作需求' });
    fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '链接离开前确认' } });
    fireEvent.click(screen.getByRole('link', { name: '返回项目管理' }));
    expect(screen.getAllByRole('dialog', { name: '放弃未保存的修改？' })).toHaveLength(1);
    fireEvent.click(within(screen.getByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '放弃修改并继续' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('硬刷新继续保护有效会话的脏输入，但会话刚失效时不能留下卸载陷阱', async () => {
    mountRouter([creationUrl()]); await screen.findByRole('textbox', { name: '创作需求' });
    fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '需要卸载保护' } });
    const dirtyUnload = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);
    const expiredUnload = new Event('beforeunload', { cancelable: true });
    act(() => { useUserStore.getState().logout(); window.dispatchEvent(expiredUnload); });
    expect(expiredUnload.defaultPrevented).toBe(false);
  });

  it('安全读取 ProjectsPage 的 project 别名，内部选择时仅写入规范 ID 参数', async () => {
    const { router } = mountRouter([`/create?project=${projectId}&stage=results&requirements=不要保留此参数`]);
    await screen.findByRole('option', { name: '主图方案' });
    expect(screen.getByRole('combobox', { name: '产品项目' })).toHaveValue(projectId);
    expect(sent('get', '/schemes')[0].params).toEqual({ projectId });
    fireEvent.change(screen.getByRole('combobox', { name: '创作方案' }), { target: { value: schemeId } });
    await screen.findByRole('textbox', { name: '创作需求' });
    expect(router.state.location.pathname + router.state.location.search).toBe(creationUrl());
    expect([...new URLSearchParams(router.state.location.search).keys()]).toEqual(['projectId', 'schemeId']);
  });

  it.each(['not-a-uuid', `${projectId}/../../private`])('非法 project 别名 %s 不得变成项目查询', async value => {
    mountRouter([`/create?project=${encodeURIComponent(value)}&schemeId=${schemeId}`]);
    await screen.findByRole('option', { name: /杯具项目/ });
    expect(sent('get', '/schemes')).toHaveLength(0);
    expect(sent('get', `/creation/schemes/${schemeId}`)).toHaveLength(0);
    expect(screen.getByRole('combobox', { name: '产品项目' })).toHaveValue('');
  });

  it('规范 projectId 优先于冲突的旧别名，不在两个项目之间悄悄回退', async () => {
    mountRouter([`/create?project=${projectB}&projectId=${projectId}&schemeId=${schemeId}`]);
    await screen.findByRole('textbox', { name: '创作需求' });
    expect(sent('get', '/schemes')[0].params).toEqual({ projectId });
    expect(screen.getByRole('combobox', { name: '产品项目' })).toHaveValue(projectId);
  });
});

describe('正式创作：按需素材版本与只读引用查看', () => {
  it('列表只有 v2 时按需读取详情 v1/v2，保持 v2 直到用户明确选择 v1，并仅保存 v1', async () => {
    respond('get', '/assets', page([{ ...asset(), versions: [version(versionB, 2)] }]));
    respond('get', `/assets/${assetId}`, { ...asset(), versions: [version(), version(versionB, 2)] });
    respond('get', `/creation/schemes/${schemeId}`, workspace({ inputs: { ...readyInputs(), references: [] }, references: [] }));
    respond('put', `/creation/schemes/${schemeId}`, workspace());
    await openWorkspace();
    fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '选择版本不能丢失此需求' } });
    fireEvent.click(screen.getByRole('button', { name: '选择正式素材' }));
    const dialog = screen.getByRole('dialog', { name: '选择正式素材版本' });
    const expand = await within(dialog).findByRole('button', { name: '查看版本与预览：产品原图' });
    expect(sent('get', `/assets/${assetId}`)).toHaveLength(0);
    expect(requests.filter(r => /\/versions\/.*\/preview$/.test(r.url))).toHaveLength(0);
    fireEvent.click(expand);
    await within(dialog).findByRole('option', { name: /版本 1/ });
    expect(within(dialog).getByRole('combobox', { name: '产品原图的素材版本' })).toHaveValue(versionB);
    fireEvent.change(within(dialog).getByRole('combobox', { name: '产品原图的素材版本' }), { target: { value: versionId } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '本次用途说明' }), { target: { value: '明确引用原始版本' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '引用此版本' }));
    expect(screen.getByRole('textbox', { name: '创作需求' })).toHaveValue('选择版本不能丢失此需求');
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].body.inputs.references).toEqual([{ assetVersionId: versionId, role: 'product-subject', description: '明确引用原始版本' }]);
    expect(sent('get', `/assets/${assetId}`)[0].config.headers.get('Authorization')).toBe('Bearer creation-owner');
  });

  it('素材列表不产生每卡片详情/预览请求，展开一项只读取这一项', async () => {
    const other = '50000000-0000-4000-8000-000000000002';
    respond('get', '/assets', page([{ ...asset(), versions: [version(versionB, 2)] }, { ...asset(), id: other, name: '第二素材', versions: [{ ...version(), assetId: other }] }]));
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '选择正式素材' }));
    const dialog = screen.getByRole('dialog', { name: '选择正式素材版本' });
    await within(dialog).findByRole('button', { name: '查看版本与预览：第二素材' });
    expect(requests.filter(r => r.url.startsWith('/assets/'))).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: '查看版本与预览：产品原图' }));
    await within(dialog).findByRole('option', { name: /版本 2/ });
    expect(sent('get', `/assets/${assetId}`)).toHaveLength(1);
    expect(requests.some(r => r.url.startsWith(`/assets/${other}`))).toBe(false);
  });

  it.each([403, 404])('素材详情 %s 时清空版本/预览，不能回退列表里的旧 v2 引用', async status => {
    respond('get', '/assets', page([{ ...asset(), versions: [version(versionB, 2)] }]));
    respond('get', `/assets/${assetId}`, { error: 'not readable' }, status);
    respond('get', `/creation/schemes/${schemeId}`, workspace({ inputs: { ...readyInputs(), references: [] }, references: [] }));
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '选择正式素材' }));
    const dialog = screen.getByRole('dialog', { name: '选择正式素材版本' });
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看版本与预览：产品原图' }));
    await within(dialog).findByText(/素材版本当前不可读取/);
    expect(within(dialog).queryByRole('option', { name: /版本 2/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('img')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '引用此版本' })).toBeDisabled();
    expect(requests.some(r => /\/versions\/.*\/preview$/.test(r.url))).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭素材选择器' }));
    expect(screen.queryByRole('combobox', { name: '素材 1 的用途角色' })).not.toBeInTheDocument();
  });

  it('素材详情 401 时移除选择器，不留下列表版本或图片的可用回退', async () => {
    respond('get', '/assets', page([{ ...asset(), versions: [version(versionB, 2)] }]));
    respond('get', `/assets/${assetId}`, { error: 'session expired' }, 401);
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '选择正式素材' }));
    fireEvent.click(await within(screen.getByRole('dialog', { name: '选择正式素材版本' })).findByRole('button', { name: '查看版本与预览：产品原图' }));
    await screen.findByRole('heading', { name: '请先登录' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(requests.some(r => /\/versions\/.*\/preview$/.test(r.url))).toBe(false);
  });

  it('授权详情不含先前选择的 v2 时不能自动改选 v1', async () => {
    respond('get', '/assets', page([{ ...asset(), versions: [version(versionB, 2)] }]));
    respond('get', `/assets/${assetId}`, { ...asset(), versions: [version()] });
    respond('get', `/creation/schemes/${schemeId}`, workspace({ inputs: { ...readyInputs(), references: [] }, references: [] }));
    await openWorkspace(); fireEvent.click(screen.getByRole('button', { name: '选择正式素材' }));
    const dialog = screen.getByRole('dialog', { name: '选择正式素材版本' });
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看版本与预览：产品原图' }));
    await within(dialog).findByRole('option', { name: /版本 1/ });
    expect(within(dialog).getByRole('button', { name: '引用此版本' })).toBeDisabled();
    expect(within(dialog).getByText(/先前选择的版本未出现在可读详情/)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole('combobox', { name: '产品原图的素材版本' }), { target: { value: versionId } });
    expect(within(dialog).getByRole('button', { name: '引用此版本' })).toBeEnabled();
  });

  it('关闭版本读取后迟到结果不进入再次打开的选择器，也不丢父级草稿', async () => {
    const pending = deferred<Reply>(); handlers.set(`get /assets/${assetId}`, () => pending.promise);
    respond('get', '/assets', page([{ ...asset(), versions: [version(versionB, 2)] }]));
    await openWorkspace(); fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '仍要保留' } });
    fireEvent.click(screen.getByRole('button', { name: '选择正式素材' }));
    let dialog = screen.getByRole('dialog', { name: '选择正式素材版本' });
    fireEvent.click(await within(dialog).findByRole('button', { name: '查看版本与预览：产品原图' }));
    await waitFor(() => expect(sent('get', `/assets/${assetId}`)).toHaveLength(1));
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭素材选择器' }));
    expect(sent('get', `/assets/${assetId}`)[0].config.signal?.aborted).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '选择正式素材' }));
    dialog = screen.getByRole('dialog', { name: '选择正式素材版本' });
    await within(dialog).findByRole('button', { name: '查看版本与预览：产品原图' });
    await act(async () => pending.resolve({ data: { ...asset(), versions: [version(), version(versionB, 2)] } }));
    expect(within(dialog).queryByRole('option', { name: /版本 1/ })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭素材选择器' }));
    expect(screen.getByRole('textbox', { name: '创作需求' })).toHaveValue('仍要保留');
  });

  it('已保存引用的 v1 预览重新授权且只读取 v1，绝不取详情首项 v2；关闭不影响未保存资料', async () => {
    respond('get', `/assets/${assetId}`, { ...asset(), versions: [version(versionB, 2), version()] });
    await openWorkspace();
    fireEvent.change(screen.getByRole('textbox', { name: '产品事实' }), { target: { value: '预览不修改此事实' } });
    expect(sent('get', `/assets/${assetId}`)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '预览素材 1' }));
    const dialog = screen.getByRole('dialog', { name: '素材引用预览' });
    await within(dialog).findByRole('img', { name: '产品原图 · 版本 1' });
    expect(sent('get', `/assets/${assetId}`)[0].config.headers.get('Authorization')).toBe('Bearer creation-owner');
    expect(sent('get', `/assets/${assetId}/versions/${versionId}/preview`)).toHaveLength(1);
    expect(sent('get', `/assets/${assetId}/versions/${versionB}/preview`)).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭预览' }));
    expect(URL.revokeObjectURL).toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: '产品事实' })).toHaveValue('预览不修改此事实');
    expect(screen.getByRole('button', { name: '请求文字策划' })).toBeDisabled();
    expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(0);
  });

  it('不可用引用不能打开预览，详情失权或精确版本缺失也不回退最新图片', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ references: [{ ...material(), available: false, previewPath: '', contentPath: '', name: '不可用素材' }] }));
    await openWorkspace(); expect(screen.getByRole('button', { name: '预览素材 1' })).toBeDisabled();
    expect(sent('get', `/assets/${assetId}`)).toHaveLength(0);
    respond('get', `/creation/schemes/${schemeId}`, workspace());
    fireEvent.click(screen.getByRole('button', { name: '刷新工作区' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '预览素材 1' })).toBeEnabled());
    respond('get', `/assets/${assetId}`, { ...asset(), versions: [version(versionB, 2)] });
    fireEvent.click(screen.getByRole('button', { name: '预览素材 1' }));
    const dialog = screen.getByRole('dialog', { name: '素材引用预览' });
    await within(dialog).findByText(/引用的确切版本当前不可读取/);
    expect(within(dialog).queryByRole('img')).not.toBeInTheDocument();
    expect(requests.some(r => /\/versions\/.*\/preview$/.test(r.url))).toBe(false);
  });

  it('本次规则默认只显示名称与版本，明确打开后查看八部分；关闭仍可无模型保存', async () => {
    const snapshot = { skillId, versionId: skillVersion, name: '杯具个人规则', number: 1, document: rules, available: true };
    respond('get', '/creation/catalog', { models: [], configured: false, message: '' });
    respond('get', `/creation/schemes/${schemeId}`, workspace({ inputs: { ...emptyInputs(), skill: { skillId, versionId: skillVersion } }, references: [], skill: snapshot }));
    respond('put', `/creation/schemes/${schemeId}`, workspace({ inputs: { ...emptyInputs(), skill: { skillId, versionId: skillVersion } }, references: [], skill: snapshot }));
    await openWorkspace();
    expect(screen.getByText(/杯具个人规则 · 版本 1/)).toBeInTheDocument();
    expect(screen.queryByText('绝不能修改商标')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看本次规则' }));
    const dialog = screen.getByRole('dialog', { name: '本次个人规则' });
    expect(within(dialog).getByText('绝不能修改商标')).toBeInTheDocument();
    expect(within(dialog).getByText('输出方向卡')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭规则查看' }));
    expect(screen.queryByText('绝不能修改商标')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].body.inputs).toEqual({ ...emptyInputs(), skill: { skillId, versionId: skillVersion } });
    expect(requests.some(r => r.url.startsWith('/skills/'))).toBe(false);
  });
});




const otherRunningRunId = '80000000-0000-4000-8000-000000000002';
const runningWithPriorDirection = () => workspace({ runs: [run({ id: otherRunningRunId, status: 'running', output: null, finishedAt: null }), run()] });
async function openPriorDirectionEditor() {
  fireEvent.change(screen.getByRole('combobox', { name: '查看策划记录' }), { target: { value: runId } });
  fireEvent.click(screen.getByRole('button', { name: '编辑后采用' }));
  return screen.getByRole('dialog', { name: '编辑方向后采用' });
}
async function armWorkspacePollingClock() {
  vi.useFakeTimers();
  // Replace the mount-time real timer with a timer on the controlled clock via a normal explicit read.
  fireEvent.click(screen.getByRole('button', { name: '刷新工作区' }));
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

describe('正式创作：后台读取不能解除编辑草稿保护', () => {
  it('只要方向编辑器打开即暂停轮询及 reconnect 读取，取消未修改编辑后恢复 GET', async () => {
    respond('get', `/creation/schemes/${schemeId}`, runningWithPriorDirection());
    mountRouter([creationUrl()]); await screen.findByText(/服务器正在策划/);
    await armWorkspacePollingClock();
    const editor = await openPriorDirectionEditor();
    const reads = sent('get', `/creation/schemes/${schemeId}`).length;
    act(() => window.dispatchEvent(new Event('online')));
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(sent('get', `/creation/schemes/${schemeId}`)).toHaveLength(reads);
    fireEvent.click(within(editor).getByRole('button', { name: '取消编辑' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2600); });
    expect(sent('get', `/creation/schemes/${schemeId}`).length).toBeGreaterThan(reads);
    expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(0);
    vi.useRealTimers();
  });

  it.each(['POP', 'programmatic'] as const)('另一运行进行中时，方向脏稿经过计时仍阻止 %s；取消保留、明确确认才离开', async navigation => {
    respond('get', `/creation/schemes/${schemeId}`, runningWithPriorDirection());
    const { router } = mountRouter(['/projects', creationUrl()], 1);
    await screen.findByText(/服务器正在策划/); await armWorkspacePollingClock();
    let editor = await openPriorDirectionEditor();
    fireEvent.change(within(editor).getByRole('textbox', { name: '方向标题' }), { target: { value: '轮询绝不能丢弃的方向稿' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    vi.useRealTimers();
    await act(async () => { if (navigation === 'POP') await router.navigate(-1); else await router.navigate('/projects'); });
    let confirmation = await screen.findByRole('dialog', { name: '放弃未保存的修改？' });
    expect(router.state.location.pathname + router.state.location.search).toBe(creationUrl());
    fireEvent.click(within(confirmation).getByRole('button', { name: '继续编辑' }));
    editor = screen.getByRole('dialog', { name: '编辑方向后采用' });
    expect(within(editor).getByRole('textbox', { name: '方向标题' })).toHaveValue('轮询绝不能丢弃的方向稿');
    expect(sent('post', `/creation/schemes/${schemeId}/direction`)).toHaveLength(0);
    await act(async () => { if (navigation === 'POP') await router.navigate(-1); else await router.navigate('/projects'); });
    confirmation = await screen.findByRole('dialog', { name: '放弃未保存的修改？' });
    fireEvent.click(within(confirmation).getByRole('button', { name: '放弃修改并继续' }));
    await screen.findByRole('heading', { name: '已离开创作工作区' });
    expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(0);
  });

  it('已在途的后台 GET 在方向编辑开始后返回，不得更新基准修订或解除路由 dirty', async () => {
    respond('get', `/creation/schemes/${schemeId}`, runningWithPriorDirection());
    const { router } = mountRouter([creationUrl()]); await screen.findByText(/服务器正在策划/);
    fireEvent.change(screen.getByRole('combobox', { name: '查看策划记录' }), { target: { value: runId } });
    const editButton = screen.getByRole('button', { name: '编辑后采用' });
    expect(editButton).toBeEnabled();
    const pending = deferred<Reply>(); handlers.set(`get /creation/schemes/${schemeId}`, () => pending.promise);
    const reads = sent('get', `/creation/schemes/${schemeId}`).length;
    // A reconnect and the already-queued click land in one React batch, before reading disables the card.
    act(() => { window.dispatchEvent(new Event('online')); fireEvent.click(editButton); });
    const editor = screen.getByRole('dialog', { name: '编辑方向后采用' });
    fireEvent.change(within(editor).getByRole('textbox', { name: '提示词' }), { target: { value: '保留当前未采用的提示词' } });
    await waitFor(() => expect(sent('get', `/creation/schemes/${schemeId}`)).toHaveLength(reads + 1));
    await act(async () => pending.resolve({ data: { ...runningWithPriorDirection(), revision: 90 } }));
    expect(screen.queryByText(/工作区修订 90/)).not.toBeInTheDocument();
    expect(within(editor).getByRole('textbox', { name: '提示词' })).toHaveValue('保留当前未采用的提示词');
    await act(async () => { await router.navigate('/projects'); });
    expect(await screen.findByRole('dialog', { name: '放弃未保存的修改？' })).toBeInTheDocument();
  });

  it('已在途的后台响应不能覆盖稍后修改的模型与素材用途，也不能偷偷采用新修订保存', async () => {
    const { router } = mountRouter([creationUrl()]); await screen.findByRole('textbox', { name: '创作需求' });
    const pending = deferred<Reply>(); handlers.set(`get /creation/schemes/${schemeId}`, () => pending.promise);
    const reads = sent('get', `/creation/schemes/${schemeId}`).length;
    const modelField = screen.getByRole('combobox', { name: '规划模型' });
    const roleField = screen.getByRole('combobox', { name: '素材 1 的用途角色' });
    act(() => {
      window.dispatchEvent(new Event('online'));
      fireEvent.change(modelField, { target: { value: '' } });
      fireEvent.change(roleField, { target: { value: 'scene-reference' } });
      fireEvent.change(screen.getByRole('textbox', { name: '素材 1 的本次用途说明' }), { target: { value: '只作场景参考，不作产品事实' } });
    });
    await waitFor(() => expect(sent('get', `/creation/schemes/${schemeId}`)).toHaveLength(reads + 1));
    await act(async () => pending.resolve({ data: workspace({ revision: 80, inputs: { ...readyInputs(), productFacts: '其他会话的更新' } }) }));
    expect(screen.getByRole('combobox', { name: '规划模型' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: '素材 1 的用途角色' })).toHaveValue('scene-reference');
    expect(screen.getByRole('textbox', { name: '素材 1 的本次用途说明' })).toHaveValue('只作场景参考，不作产品事实');
    expect(screen.queryByText(/工作区修订 80/)).not.toBeInTheDocument();
    await act(async () => { await router.navigate('/projects'); });
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '继续编辑' }));
    respond('put', `/creation/schemes/${schemeId}`, workspace());
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].body.revision).toBe(1);
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].body.inputs.modelSelection).toBe('');
    expect(sent('put', `/creation/schemes/${schemeId}`)[0].body.inputs.references).toEqual([{ assetVersionId: versionId, role: 'scene-reference', description: '只作场景参考，不作产品事实' }]);
  });

  it('方向采用回执被 accept 接收时仍报告编辑 dirty，只有编辑器明确完成后才报告 clean', async () => {
    const onDirty = vi.fn();
    respond('get', `/creation/schemes/${schemeId}`, workspace({ runs: [run()] }));
    respond('post', `/creation/schemes/${schemeId}/direction`, workspace({ revision: 2, stage: 'samples', runs: [run()], selectedDirection: { id: 'choice', runId, directionId, inputRevision: 1, content } }));
    const router = createMemoryRouter([{ path: '*', element: <WorkspaceEditor identity={sessionIdentity()} schemeId={schemeId} projectId={projectId}
      platforms={[]} catalog={{ models: [model], configured: true, message: '' }} catalogError="" onScope={() => {}} onDirty={onDirty}
      confirmDiscard={action => action()} onScheme={() => {}} refreshCatalog={() => {}} /> }]);
    mountedRouters.push(router); render(<RouterProvider router={router} />);
    fireEvent.click(await screen.findByRole('button', { name: '编辑后采用' }));
    const editor = screen.getByRole('dialog', { name: '编辑方向后采用' });
    fireEvent.change(within(editor).getByRole('textbox', { name: '方向标题' }), { target: { value: '采用这个编辑稿' } });
    onDirty.mockClear();
    fireEvent.click(within(editor).getByRole('button', { name: '保存并采用此方向' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑方向后采用' })).not.toBeInTheDocument());
    expect(onDirty.mock.calls.map(([dirty]) => dirty)).toEqual([true, false]);
  });

  it('在途后台 GET 返回失权时仍撤销私有编辑，不因草稿保护保留已失权内容', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ runs: [run()] }));
    const { router } = mountRouter([creationUrl()]); await screen.findByRole('button', { name: '编辑后采用' });
    const pending = deferred<Reply>(); handlers.set(`get /creation/schemes/${schemeId}`, () => pending.promise);
    const editButton = screen.getByRole('button', { name: '编辑后采用' });
    act(() => { window.dispatchEvent(new Event('online')); fireEvent.click(editButton); });
    const editor = screen.getByRole('dialog', { name: '编辑方向后采用' });
    fireEvent.change(within(editor).getByRole('textbox', { name: '方向标题' }), { target: { value: '不可泄露的旧权限编辑' } });
    await act(async () => pending.resolve({ status: 403, data: { error: 'Access revoked' } }));
    await screen.findByText(/当前账号无权访问/);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(async () => { await router.navigate('/projects'); });
    expect(router.state.location.pathname).toBe('/projects');
  });
});

type GuardedDialogKind = 'project' | 'scheme' | 'purpose' | 'file' | 'upload';
async function openLocalDraft(kind: GuardedDialogKind) {
  respond('get', '/assets', page());
  const pending = deferred<Reply>();
  if (kind === 'upload') handlers.set('post /assets', () => pending.promise);
  if (kind === 'project' || kind === 'scheme') {
    fireEvent.click(screen.getByRole('button', { name: kind === 'project' ? '新建项目' : '新建方案' }));
    const title = kind === 'project' ? '新建产品项目' : '新建创作方案';
    const dialog = screen.getByRole('dialog', { name: title });
    const field = kind === 'project' ? '项目名称' : '方案名称';
    fireEvent.change(within(dialog).getByRole('textbox', { name: field }), { target: { value: '只有弹窗内存在的草稿' } });
    if (kind === 'project') fireEvent.change(within(dialog).getByRole('textbox', { name: '项目说明' }), { target: { value: '尚未创建的说明' } });
    return { title, field, pending };
  }
  fireEvent.click(screen.getByRole('button', { name: '选择正式素材' }));
  const title = '选择正式素材版本'; const dialog = screen.getByRole('dialog', { name: title });
  if (kind === 'purpose') fireEvent.change(within(dialog).getByRole('textbox', { name: '本次用途说明' }), { target: { value: '只在选择器里的用途草稿' } });
  else {
    fireEvent.change(within(dialog).getByLabelText('上传图片文件'), { target: { files: [new File(['local-only'], 'pending-reference.png', { type: 'image/png' })] } });
    if (kind === 'upload') {
      fireEvent.click(within(dialog).getByRole('button', { name: '上传并引用' }));
      await waitFor(() => expect(sent('post', '/assets')).toHaveLength(1));
    }
  }
  return { title, field: kind === 'purpose' ? '本次用途说明' : '上传素材名称', pending };
}
function unloadIsBlocked() { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; }

describe('正式创作：弹窗草稿与待完成写入合并到页面保护', () => {
  const cases = (['project', 'scheme', 'purpose', 'file', 'upload'] as const).flatMap(kind => (['back', 'forward', 'programmatic'] as const).map(navigation => ({ kind, navigation })));
  it.each(cases)('$kind 弹窗单独的草稿/待完成写入同时阻止 $navigation 和卸载，取消保留、明确确认才离开', async ({ kind, navigation }) => {
    const { router } = mountRouter(['/projects', creationUrl(), '/after'], 1);
    await screen.findByRole('textbox', { name: '创作需求' });
    expect(unloadIsBlocked()).toBe(false);
    const { title, field, pending } = await openLocalDraft(kind);
    expect(unloadIsBlocked()).toBe(true);
    const destination = navigation === 'back' ? -1 : navigation === 'forward' ? 1 : '/projects';
    await act(async () => { if (typeof destination === 'number') await router.navigate(destination); else await router.navigate(destination); });
    let confirmation = await screen.findByRole('dialog', { name: '放弃未保存的修改？' });
    expect(screen.getAllByRole('dialog', { name: '放弃未保存的修改？' })).toHaveLength(1);
    expect(router.state.location.pathname + router.state.location.search).toBe(creationUrl());
    fireEvent.click(within(confirmation).getByRole('button', { name: '继续编辑' }));
    const dialog = screen.getByRole('dialog', { name: title });
    expect(within(dialog).getByRole('textbox', { name: field })).not.toHaveValue('');
    expect(unloadIsBlocked()).toBe(true);
    expect(screen.queryByRole('dialog', { name: '放弃未保存的修改？' })).not.toBeInTheDocument();
    await act(async () => { if (typeof destination === 'number') await router.navigate(destination); else await router.navigate(destination); });
    confirmation = await screen.findByRole('dialog', { name: '放弃未保存的修改？' });
    fireEvent.click(within(confirmation).getByRole('button', { name: '放弃修改并继续' }));
    await screen.findByRole('heading', { name: '已离开创作工作区' });
    expect(router.state.location.pathname).toBe(navigation === 'forward' ? '/after' : '/projects');
    if (kind === 'upload') {
      expect(sent('post', '/assets')[0].config.signal?.aborted).toBe(true);
      await act(async () => pending.resolve({ data: { ...asset(), versions: [version(versionB, 2)] }, status: 201 }));
      expect(router.state.location.pathname).toBe(navigation === 'forward' ? '/after' : '/projects');
    }
    expect(sent('post', `/creation/schemes/${schemeId}/plans`)).toHaveLength(0);
  });

  it('没有选中工作区时，新建项目弹窗也拥有自己的页面卸载与路由保护', async () => {
    const { router } = mountRouter(['/projects', '/create'], 1);
    await screen.findByRole('option', { name: /杯具项目/ });
    await openLocalDraft('project'); expect(unloadIsBlocked()).toBe(true);
    await act(async () => { await router.navigate(-1); });
    expect(await screen.findByRole('dialog', { name: '放弃未保存的修改？' })).toBeInTheDocument();
  });

  it('清除弹窗注册不能清除已有工作区 dirty，确认关闭后仍保护父级需求', async () => {
    const { router } = mountRouter(['/projects', creationUrl()], 1);
    await screen.findByRole('textbox', { name: '创作需求' });
    fireEvent.change(screen.getByRole('textbox', { name: '创作需求' }), { target: { value: '父级需求仍然没有保存' } });
    await openLocalDraft('purpose');
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择正式素材版本' })).getByRole('button', { name: '关闭素材选择器' }));
    expect(screen.getAllByRole('dialog', { name: '放弃未保存的修改？' })).toHaveLength(1);
    fireEvent.click(within(screen.getByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '放弃修改并继续' }));
    expect(screen.getByRole('textbox', { name: '创作需求' })).toHaveValue('父级需求仍然没有保存');
    expect(unloadIsBlocked()).toBe(true);
    await act(async () => { await router.navigate(-1); });
    expect(await screen.findByRole('dialog', { name: '放弃未保存的修改？' })).toBeInTheDocument();
  });

  it('弹窗清除注册也不能清掉方向编辑器的 dirty', async () => {
    respond('get', `/creation/schemes/${schemeId}`, workspace({ runs: [run()] }));
    const { router } = mountRouter([creationUrl()]);
    fireEvent.click(await screen.findByRole('button', { name: '编辑后采用' }));
    const editor = screen.getByRole('dialog', { name: '编辑方向后采用' });
    fireEvent.change(within(editor).getByRole('textbox', { name: '方向标题' }), { target: { value: '原方向稿不该被其他注册清掉' } });
    // The programmatic open simulates another dialog consumer without overwriting the direction contribution.
    respond('get', '/assets', page());
    fireEvent.click(screen.getByRole('button', { name: '选择正式素材', hidden: true }));
    let picker = screen.getByRole('dialog', { name: '选择正式素材版本' });
    fireEvent.change(within(picker).getByRole('textbox', { name: '本次用途说明' }), { target: { value: '临时用途' } });
    fireEvent.click(within(picker).getByRole('button', { name: '关闭素材选择器' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '放弃修改并继续' }));
    expect(within(screen.getByRole('dialog', { name: '编辑方向后采用' })).getByRole('textbox', { name: '方向标题' })).toHaveValue('原方向稿不该被其他注册清掉');
    expect(unloadIsBlocked()).toBe(true);
    await act(async () => { await router.navigate('/projects'); });
    expect(await screen.findByRole('dialog', { name: '放弃未保存的修改？' })).toBeInTheDocument();
  });

  it('关闭弹窗确认与后退共享一层确认；取消后退不重新弹出旧关闭意图', async () => {
    const { router } = mountRouter(['/projects', creationUrl()], 1);
    await screen.findByRole('textbox', { name: '创作需求' }); await openLocalDraft('project');
    fireEvent.click(within(screen.getByRole('dialog', { name: '新建产品项目' })).getByRole('button', { name: '取消' }));
    expect(screen.getAllByRole('dialog', { name: '放弃未保存的修改？' })).toHaveLength(1);
    await act(async () => { await router.navigate(-1); });
    expect(screen.getAllByRole('dialog', { name: '放弃未保存的修改？' })).toHaveLength(1);
    fireEvent.click(within(screen.getByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '继续编辑' }));
    expect(screen.queryByRole('dialog', { name: '放弃未保存的修改？' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('dialog', { name: '新建产品项目' })).getByRole('textbox', { name: '项目名称' })).toHaveValue('只有弹窗内存在的草稿');
    expect(router.state.location.pathname + router.state.location.search).toBe(creationUrl());
  });

  it('确认关闭只释放该弹窗，干净工作区不留下孤立的卸载/路由拦截', async () => {
    const { router } = mountRouter([creationUrl()]); await screen.findByRole('textbox', { name: '创作需求' });
    await openLocalDraft('purpose');
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择正式素材版本' })).getByRole('button', { name: '关闭素材选择器' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '放弃修改并继续' }));
    expect(unloadIsBlocked()).toBe(false);
    await act(async () => { await router.navigate('/projects'); });
    expect(router.state.location.pathname).toBe('/projects');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('创建成功释放本地 dirty/pending 后才切换，不能再次要求丢弃已经创建的项目', async () => {
    respond('post', '/projects', project(projectB, '新建项目成功'), 201);
    const { router } = mountRouter([creationUrl()]); await screen.findByRole('textbox', { name: '创作需求' });
    await openLocalDraft('project'); const dialog = screen.getByRole('dialog', { name: '新建产品项目' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '产品 SKU' }), { target: { value: 'LOCAL-NEW-PROJECT' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建项目' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(router.state.location.search).toBe(`?projectId=${projectB}`);
    expect(unloadIsBlocked()).toBe(false);
    await act(async () => { await router.navigate('/projects'); });
    expect(router.state.location.pathname).toBe('/projects');
  });

  it('上传成功释放弹窗注册，但新引用作为未保存工作区输入继续受到保护', async () => {
    respond('get', '/assets', page()); respond('post', '/assets', { ...asset(), versions: [version(versionB, 2)] }, 201);
    const { router } = mountRouter([creationUrl()]); await screen.findByRole('textbox', { name: '创作需求' });
    await openLocalDraft('file');
    fireEvent.click(within(screen.getByRole('dialog', { name: '选择正式素材版本' })).getByRole('button', { name: '上传并引用' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('combobox', { name: '素材 2 的用途角色' })).toBeInTheDocument();
    expect(unloadIsBlocked()).toBe(true);
    await act(async () => { await router.navigate('/projects'); });
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '继续编辑' }));
    respond('put', `/creation/schemes/${schemeId}`, workspace());
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await waitFor(() => expect(sent('put', `/creation/schemes/${schemeId}`)).toHaveLength(1));
    await waitFor(() => expect(unloadIsBlocked()).toBe(false));
    await act(async () => { await router.navigate('/projects'); });
    expect(router.state.location.pathname).toBe('/projects');
  });

  it.each(['project', 'upload'] as const)('%s 弹窗待处理时注销/撤权也必须同步绕过并清除页面保护', async kind => {
    const { router } = mountRouter([creationUrl()]); await screen.findByRole('textbox', { name: '创作需求' });
    const { pending } = await openLocalDraft(kind);
    expect(unloadIsBlocked()).toBe(true);
    await act(async () => { await router.navigate('/projects'); });
    await screen.findByRole('dialog', { name: '放弃未保存的修改？' });
    let staleUnloadBlocked = true;
    await act(async () => {
      if (kind === 'project') useUserStore.getState().logout();
      else useUserStore.setState({ permissions: { ...useUserStore.getState().permissions!, canUseWorkspace: false } });
      staleUnloadBlocked = unloadIsBlocked(); await router.navigate('/login');
    });
    expect(staleUnloadBlocked).toBe(false);
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    if (kind === 'upload') {
      expect(sent('post', '/assets')[0].config.signal?.aborted).toBe(true);
      await act(async () => pending.resolve({ data: { ...asset(), versions: [version(versionB, 2)] }, status: 201 }));
      expect(router.state.location.pathname).toBe('/login');
    }
  });

  it('同路径切换确认会撤销新建弹窗的旧 POST，迟到成功不能把新方案切回旧项目', async () => {
    const pending = deferred<Reply>(); handlers.set('post /projects', () => pending.promise);
    const { router } = mountRouter([creationUrl()]); await screen.findByRole('textbox', { name: '创作需求' });
    await openLocalDraft('project'); const dialog = screen.getByRole('dialog', { name: '新建产品项目' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '产品 SKU' }), { target: { value: 'PENDING-CREATION' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建项目' }));
    await waitFor(() => expect(sent('post', '/projects')).toHaveLength(1));
    await act(async () => { await router.navigate(creationUrl(schemeB)); });
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的修改？' })).getByRole('button', { name: '放弃修改并继续' }));
    await screen.findByDisplayValue('详情专用需求');
    expect(sent('post', '/projects')[0].config.signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ data: project(projectB, '迟到的旧创建'), status: 201 }));
    expect(router.state.location.pathname + router.state.location.search).toBe(creationUrl(schemeB));
    expect(unloadIsBlocked()).toBe(false);
  });
});
