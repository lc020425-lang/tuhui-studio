import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { api } from '../src/api';
import { useAdminStore, useUserStore } from '../src/store';
import { HandoffManagement } from '../src/features/identity/HandoffManagement';
import { listHandoffCandidates, listIdentityEvents, transferOwnership, type HandoffCandidate, type HandoffKind, type IdentityEvent } from '../src/features/identity/handoff-api';
import type { Member } from '../src/features/identity/types';
import studioStyles from '../src/components/studio-ui/studio-ui.module.css';

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const member = (id: number, username: string, isActive = true): Member => ({ id: uuid(id), username, isActive, revision: 1, roles: ['designer'], createdAt: '2026-09-06T00:00:00Z' });
const source = member(1, 'source.owner', false);
const recipient = member(2, 'recipient.owner');
const inactive = member(3, 'inactive.member', false);
const another = member(4, 'another.owner');
const candidate = (type: HandoffKind, id: number, name: string): HandoffCandidate => ({ id: uuid(id), type, name, projectId: type === 'scheme' || type === 'asset' ? uuid(101) : null, schemeId: type === 'asset' ? uuid(102) : null, revision: type === 'skill' ? null : 2, archived: false });
const labels = { project: '项目', scheme: '方案', asset: '资产', skill: 'Skill' };
const records = {
  project: candidate('project', 101, '项目甲'), scheme: candidate('scheme', 101, '方案甲'),
  asset: candidate('asset', 103, '资产甲'), skill: candidate('skill', 104, '个人偏好'),
};
const originalAdapter = api.defaults.adapter;
const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
const requests: InternalAxiosRequestConfig[] = [];
let memberPages: Member[][];
let candidates: (config: InternalAxiosRequestConfig) => Promise<{ items: HandoffCandidate[]; page: number; pageSize: number; hasMore: boolean }>;
let events: IdentityEvent[][];
let post: (config: InternalAxiosRequestConfig) => Promise<unknown>;
const posts = () => requests.filter(request => request.method === 'post');
const candidatesRequests = () => requests.filter(request => request.url === '/identity/handoff-candidates');
function failure(config: InternalAxiosRequestConfig, status: number, error: string) {
  return new AxiosError('Request failed', undefined, config, undefined, { data: { error }, status, statusText: 'Failed', headers: {}, config });
}
async function choose(label: string, name: string | RegExp) {
  const trigger = screen.getByRole('combobox', { name: label });
  await waitFor(() => expect(trigger).toBeEnabled());
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  const listbox = await screen.findByRole('listbox', { name: label });
  const option = within(listbox).getByRole('option', { name });
  fireEvent.keyDown(option, { key: 'Enter' });
  await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
}
async function chooseOwners() {
  await choose('来源成员', /source.owner/);
  await choose('接收成员', /recipient.owner/);
}
async function pick(kind: HandoffKind) {
  if (kind !== 'project') await choose('资源类型', labels[kind]);
  fireEvent.click(await screen.findByRole('checkbox', { name: `选择 ${labels[kind]} ${records[kind].name}` }));
}
async function review() {
  const button = screen.getByRole('button', { name: '审阅交接' });
  fireEvent.click(button);
  return screen.findByRole('dialog', { name: '确认所有权交接' });
}

beforeAll(() => { if (!originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} }); });
afterAll(() => {
  if (originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScroll);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});
beforeEach(() => {
  requests.length = 0;
  memberPages = [[source, recipient, inactive, another]];
  events = [[]];
  candidates = async config => ({ items: [records[config.params.kind as HandoffKind]], page: config.params.page, pageSize: 30, hasMore: false });
  post = async config => ({ success: true, eventId: uuid(900), count: JSON.parse(config.data).items.length });
  useUserStore.getState().setAuth('synthetic-handoff-session', 'manager');
  useAdminStore.getState().setAuth('synthetic-unrelated-admin', 'manager');
  api.defaults.adapter = async config => {
    requests.push(config);
    let data: unknown;
    if (config.method === 'post') data = await post(config);
    else if (config.url === '/identity/members') data = { items: memberPages[config.params.page - 1] || [], page: config.params.page, pageSize: 30, hasMore: config.params.page < memberPages.length };
    else if (config.url === '/identity/handoff-candidates') data = await candidates(config);
    else if (config.url === '/identity/events') data = { items: events[config.params.page - 1] || [], page: config.params.page, pageSize: 30, hasMore: config.params.page < events.length };
    else throw new Error('Unexpected local test request');
    return { data, status: 200, statusText: 'OK', headers: {}, config };
  };
});
afterEach(() => { cleanup(); api.defaults.adapter = originalAdapter; useUserStore.getState().logout(); useAdminStore.getState().logout(); vi.restoreAllMocks(); });

describe('ownership handoff request boundaries', () => {
  it('uses real paginated candidate/audit routes, cancellation signals and the unified user JWT', async () => {
    const signal = new AbortController().signal;
    await listHandoffCandidates({ ownerId: source.id, kind: 'skill', page: 2 }, signal);
    await listIdentityEvents(3, signal);
    expect(requests.map(request => [request.method, request.url, request.params])).toEqual([
      ['get', '/identity/handoff-candidates', { ownerId: source.id, kind: 'skill', page: 2, pageSize: 30 }],
      ['get', '/identity/events', { page: 3, pageSize: 30 }],
    ]);
    for (const request of requests) {
      expect(request.baseURL).toBe('/api'); expect(request.signal).toBe(signal);
      expect(request.headers.get('Authorization') === 'Bearer synthetic-handoff-session').toBe(true);
    }
  });

  it('whitelists only owner IDs and selected type/id pairs; never alters creator, visibility or revision', async () => {
    const selectedWithMetadata = { ...records.asset, createdById: 'never-send', visibility: 'internal' };
    await transferOwnership({ fromUserId: source.id, toUserId: recipient.id, items: [selectedWithMetadata] });
    expect(posts()[0].url).toBe('/identity/handoffs');
    expect(JSON.parse(posts()[0].data)).toEqual({ fromUserId: source.id, toUserId: recipient.id, items: [{ type: 'asset', id: uuid(103) }] });
  });
});

describe('explicit ownership selection and confirmation', () => {
  it('does not infer owners, fetch resources, or transfer anything until explicitly selected', async () => {
    render(<HandoffManagement />);
    await waitFor(() => expect(screen.getByRole('combobox', { name: '来源成员' })).toBeEnabled());
    expect(screen.getByRole('combobox', { name: '来源成员' })).toHaveTextContent('请选择');
    expect(screen.getByRole('button', { name: '审阅交接' })).toBeDisabled();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(candidatesRequests()).toHaveLength(0); expect(posts()).toHaveLength(0);
  });

  it('pages member options explicitly, retaining the source selection while another page is loaded', async () => {
    memberPages = [[source, inactive], [recipient, another]];
    render(<HandoffManagement />);
    await choose('来源成员', /source.owner/);
    fireEvent.click(screen.getByRole('button', { name: '来源成员下一页' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '来源成员' })).toBeEnabled());
    expect(screen.getByRole('combobox', { name: '来源成员' })).toHaveTextContent('source.owner');
    fireEvent.click(screen.getByRole('button', { name: '接收成员下一页' }));
    await choose('接收成员', /recipient.owner/);
    expect(requests.filter(request => request.url === '/identity/members' && request.params.page === 2)).toHaveLength(2);
    expect(candidatesRequests()[0].params).toEqual({ ownerId: source.id, kind: 'project', page: 1, pageSize: 30 });
  });

  it('allows an inactive source but never the same or inactive recipient', async () => {
    render(<HandoffManagement />);
    await choose('来源成员', /source.owner/);
    const trigger = screen.getByRole('combobox', { name: '接收成员' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const same = await screen.findByRole('option', { name: /source.owner/ });
    const disabled = screen.getByRole('option', { name: /inactive.member/ });
    expect(same).toHaveAttribute('aria-disabled', 'true'); expect(disabled).toHaveAttribute('aria-disabled', 'true');
    fireEvent.keyDown(disabled, { key: 'Enter' });
    expect(trigger).toHaveTextContent('请选择');
    fireEvent.keyDown(screen.getByRole('option', { name: /recipient.owner/ }), { key: 'Enter' });
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    await pick('project');
    expect(screen.getByRole('button', { name: '审阅交接' })).toBeEnabled();
    expect(posts()).toHaveLength(0);
  });

  it('keeps mixed stable type/id selections across kinds and posts only the explicit four resources', async () => {
    const completed = vi.fn();
    render(<HandoffManagement onHandoffCompleted={completed} />);
    await chooseOwners();
    for (const kind of ['project', 'scheme', 'asset', 'skill'] as const) await pick(kind);
    const selected = screen.getByRole('region', { name: '已选资源' });
    expect(within(selected).getAllByRole('button', { name: /^移除 / })).toHaveLength(4);
    expect(posts()).toHaveLength(0);
    const dialog = await review();
    expect(within(dialog).getByText('source.owner')).toBeInTheDocument(); expect(within(dialog).getByText('recipient.owner')).toBeInTheDocument();
    for (const item of Object.values(records)) expect(within(dialog).getByText(item.name)).toBeInTheDocument();
    expect(dialog).toHaveTextContent('共 4 项'); expect(dialog).toHaveTextContent('不会自动');
    expect(dialog).toHaveTextContent('原创建者'); expect(dialog).toHaveTextContent('可见性');
    fireEvent.click(within(dialog).getByRole('button', { name: '确认交接 4 项' }));
    await waitFor(() => expect(completed).toHaveBeenCalledOnce());
    expect(JSON.parse(posts()[0].data)).toEqual({ fromUserId: source.id, toUserId: recipient.id,
      items: Object.values(records).map(({ type, id }) => ({ type, id })) });
    expect(completed).toHaveBeenCalledWith({ success: true, eventId: uuid(900), count: 4, fromUserId: source.id, toUserId: recipient.id });
    expect(screen.getByRole('region', { name: '已选资源' })).toHaveTextContent('0 / 100');
  });

  it('blocks duplicate confirmation while one real POST is pending', async () => {
    let resolve!: (value: unknown) => void;
    post = () => new Promise(done => { resolve = done; });
    render(<HandoffManagement />); await chooseOwners(); await pick('asset');
    const dialog = await review();
    const confirm = within(dialog).getByRole('button', { name: '确认交接 1 项' });
    act(() => { fireEvent.click(confirm); fireEvent.click(confirm); });
    await waitFor(() => expect(posts()).toHaveLength(1)); expect(confirm).toBeDisabled();
    await act(async () => resolve({ success: true, eventId: uuid(900), count: 1 }));
    expect(await screen.findByText('交接完成：1 项。')).toBeInTheDocument();
  });

  it('preserves the complete mixed selection on private-scope 409, reports no partial success, then retries only after explicit review', async () => {
    post = async config => { throw failure(config, 409, 'Recipient cannot access the private parent scope; explicitly include necessary parents or cancel the handoff'); };
    const completed = vi.fn();
    render(<HandoffManagement onHandoffCompleted={completed} />); await chooseOwners(); await pick('scheme'); await pick('asset');
    let dialog = await review();
    fireEvent.click(within(dialog).getByRole('button', { name: '确认交接 2 项' }));
    const error = await within(dialog).findByRole('alert');
    expect(error).toHaveTextContent('私有父级'); expect(error).toHaveTextContent('未转移任何资源');
    expect(completed).not.toHaveBeenCalled(); expect(posts()).toHaveLength(1);
    expect(screen.queryByText(/交接完成/)).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '返回调整选择' }));
    const selected = screen.getByRole('region', { name: '已选资源' });
    expect(within(selected).getByText('方案甲')).toBeInTheDocument(); expect(within(selected).getByText('资产甲')).toBeInTheDocument();
    expect(selected).toHaveTextContent('2 / 100');
    await choose('资源类型', '项目'); await pick('project');
    post = async () => ({ success: true, eventId: uuid(901), count: 3 });
    dialog = await review();
    fireEvent.click(within(dialog).getByRole('button', { name: '确认交接 3 项' }));
    await waitFor(() => expect(completed).toHaveBeenCalledOnce());
    expect(posts()).toHaveLength(2);
    expect(JSON.parse(posts()[1].data).items).toEqual([
      { type: 'scheme', id: records.scheme.id }, { type: 'asset', id: records.asset.id }, { type: 'project', id: records.project.id },
    ]);
  });

  it.each([
    ['Private parent handoff would strand unselected content; select a coherent explicit scope or cancel', '未选中的子资源'],
    ['Recipient must be an active member', '接收成员已停用'],
    ['An object is unavailable or no longer belongs to the original owner; nothing transferred', '归属已变化'],
  ])('maps the specific 409 %s without echoing raw server text', async (message, expected) => {
    post = async config => { throw failure(config, 409, message); };
    render(<HandoffManagement />); await chooseOwners(); await pick('project');
    const dialog = await review(); fireEvent.click(within(dialog).getByRole('button', { name: '确认交接 1 项' }));
    const error = await within(dialog).findByRole('alert');
    expect(error).toHaveTextContent(expected); expect(error).toHaveTextContent('未转移任何资源');
    expect(document.body.textContent?.includes(message)).toBe(false);
  });

  it('caps the cross-page selection at 100 and allows removal before selecting another actual candidate', async () => {
    candidates = async config => {
      const all = Array.from({ length: 101 }, (_, index) => candidate('project', 1000 + index, `分页项目 ${index + 1}`));
      const page = config.params.page;
      return { items: all.slice((page - 1) * 30, page * 30), page, pageSize: 30, hasMore: page < 4 };
    };
    render(<HandoffManagement />); await chooseOwners();
    for (let page = 1; page <= 4; page++) {
      await screen.findByRole('checkbox', { name: `选择 项目 分页项目 ${(page - 1) * 30 + 1}` });
      for (const checkbox of screen.getAllByRole('checkbox', { name: /^选择 项目/ })) {
        if (!(checkbox as HTMLInputElement).disabled) fireEvent.click(checkbox);
      }
      if (page < 4) fireEvent.click(screen.getByRole('button', { name: '候选资源下一页' }));
    }
    expect(screen.getByRole('region', { name: '已选资源' })).toHaveTextContent('100 / 100');
    expect(screen.getByRole('checkbox', { name: '选择 项目 分页项目 101' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 项目 分页项目 100' }));
    expect(screen.getByRole('checkbox', { name: '选择 项目 分页项目 101' })).toBeEnabled();
    fireEvent.click(screen.getByRole('checkbox', { name: '选择 项目 分页项目 101' }));
    expect(screen.getByRole('region', { name: '已选资源' })).toHaveTextContent('100 / 100');
    expect(posts()).toHaveLength(0);
  });

  it('clears mixed selections immediately when the source changes, without inferring child transfers', async () => {
    render(<HandoffManagement />); await chooseOwners(); await pick('project'); await pick('asset');
    await choose('来源成员', /another.owner/);
    expect(screen.getByRole('region', { name: '已选资源' })).toHaveTextContent('0 / 100');
    expect(screen.getByRole('button', { name: '审阅交接' })).toBeDisabled();
    await waitFor(() => expect(candidatesRequests().at(-1)?.params.ownerId).toBe(another.id));
    expect(candidatesRequests().at(-1)?.params.kind).toBe('project'); expect(posts()).toHaveLength(0);
  });

  it('does not accept old-source candidate results after selection has switched', async () => {
    let resolve!: (value: unknown) => void;
    candidates = config => config.params.ownerId === source.id ? new Promise(done => { resolve = done as typeof resolve; })
      : Promise.resolve({ items: [candidate('project', 808, '新来源项目')], page: 1, pageSize: 30, hasMore: false });
    render(<HandoffManagement />); await choose('来源成员', /source.owner/);
    await waitFor(() => expect(candidatesRequests()).toHaveLength(1));
    const oldRequest = candidatesRequests()[0];
    await choose('来源成员', /another.owner/);
    expect(await screen.findByRole('checkbox', { name: '选择 项目 新来源项目' })).toBeInTheDocument();
    expect(oldRequest.signal?.aborted).toBe(true);
    await act(async () => resolve({ items: [candidate('project', 809, '旧来源迟到项目')], page: 1, pageSize: 30, hasMore: false }));
    expect(screen.queryByText('旧来源迟到项目')).not.toBeInTheDocument();
  });

  it('uses a bounded shared dialog, safe initial focus and explicit return focus on cancellation', async () => {
    records.project.name = '长项目名称'.repeat(100);
    try {
      render(<HandoffManagement />); await chooseOwners(); await pick('project');
      const trigger = screen.getByRole('button', { name: '审阅交接' });
      const dialog = await review();
      expect(dialog).toHaveClass(studioStyles.modal, studioStyles.dialog);
      const cancel = within(dialog).getByRole('button', { name: '返回调整选择' });
      await waitFor(() => expect(cancel).toHaveFocus());
      expect(cancel.closest('footer')).toHaveClass(studioStyles.modalFooter);
      expect(within(dialog).getByRole('list', { name: '确认资源清单' }).closest(`.${studioStyles.modalBody}`)).not.toBeNull();
      fireEvent.keyDown(dialog, { key: 'Escape' });
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(posts()).toHaveLength(0);
    } finally { records.project.name = '项目甲'; }
  });

  it('preserves selection and blocks blind retry when a response cannot confirm complete atomic success', async () => {
    post = async () => ({ success: true, eventId: uuid(900), count: 0 });
    const completed = vi.fn();
    render(<HandoffManagement onHandoffCompleted={completed} />); await chooseOwners(); await pick('asset');
    const dialog = await review(); fireEvent.click(within(dialog).getByRole('button', { name: '确认交接 1 项' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('无法确认');
    expect(completed).not.toHaveBeenCalled(); expect(screen.queryByText(/交接完成/)).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: '确认交接 1 项' })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole('button', { name: '返回调整选择' }));
    expect(screen.getByRole('region', { name: '已选资源' })).toHaveTextContent('1 / 100');
    expect(screen.getByRole('button', { name: '审阅交接' })).toBeDisabled();
  });

  it('invalidates a pending handoff and all local selection even for a batched A→B→A session transition', async () => {
    let resolve!: (value: unknown) => void;
    post = () => new Promise(done => { resolve = done; });
    const completed = vi.fn();
    render(<HandoffManagement onHandoffCompleted={completed} />); await chooseOwners(); await pick('project');
    const dialog = await review(); fireEvent.click(within(dialog).getByRole('button', { name: '确认交接 1 项' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    act(() => {
      useUserStore.getState().setAuth('synthetic-other-session', 'other');
      useUserStore.getState().setAuth('synthetic-handoff-session', 'manager');
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: '已选资源' })).toHaveTextContent('0 / 100');
    await waitFor(() => expect(screen.getByRole('combobox', { name: '来源成员' })).toHaveTextContent('请选择'));
    expect(posts()[0].signal?.aborted).toBe(true);
    await act(async () => resolve({ success: true, eventId: uuid(900), count: 1 }));
    expect(completed).not.toHaveBeenCalled(); expect(screen.queryByText(/交接完成/)).not.toBeInTheDocument();
  });
});

describe('safe page-local audit summaries', () => {
  it('maps ownership details and loaded member names, but never dumps nested credentials or arbitrary event types', async () => {
    const sensitive = 'synthetic-audit-secret-do-not-render';
    events = [[
      { id: uuid(501), type: 'ownership.transferred', actorId: another.id, subjectId: source.id, createdAt: '2026-09-06T01:00:00Z', detail: { fromUserId: source.id, toUserId: recipient.id, items: [{ type: 'asset', id: records.asset.id, password: sensitive }, { type: 'skill', id: records.skill.id }], token: sensitive } },
      { id: uuid(502), type: 'member.updated', actorId: another.id, subjectId: recipient.id, createdAt: '2026-09-06T01:01:00Z', detail: { before: { password: sensitive }, after: { token: sensitive } } },
      { id: uuid(503), type: sensitive, actorId: sensitive, subjectId: sensitive, createdAt: sensitive, detail: { password: sensitive } },
    ], []];
    render(<HandoffManagement />);
    const history = screen.getByRole('region', { name: '交接与审计记录' });
    await within(history).findByText('所有权交接');
    await waitFor(() => expect(history).toHaveTextContent('source.owner'));
    expect(history).toHaveTextContent('recipient.owner'); expect(history).toHaveTextContent('资产 1'); expect(history).toHaveTextContent('Skill 1');
    expect(history).toHaveTextContent('仅筛选当前'); expect(history).toHaveTextContent('不是全部历史');
    fireEvent.click(within(history).getByRole('checkbox', { name: '仅显示当前页的交接记录' }));
    expect(within(history).getByText('成员角色或状态变更')).toBeInTheDocument();
    expect(within(history).getByText('其他身份事件')).toBeInTheDocument();
    expect(document.body.innerHTML.includes(sensitive)).toBe(false);
    expect(history.querySelector('pre')).toBeNull();
    fireEvent.click(within(history).getByRole('button', { name: '审计记录下一页' }));
    expect(await within(history).findByText('本页没有符合筛选的记录')).toBeInTheDocument();
    const reads = requests.filter(request => request.url === '/identity/events');
    expect(reads.map(request => request.params)).toEqual([{ page: 1, pageSize: 30 }, { page: 2, pageSize: 30 }]);
  });

  it('shows safe 403 feedback without candidates, writes, raw diagnostics or a fake history count', async () => {
    api.defaults.adapter = async config => { requests.push(config); throw failure(config, 403, 'sensitive-internal-diagnostic'); };
    render(<HandoffManagement />);
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0));
    expect(screen.getAllByRole('alert').every(alert => alert.textContent?.includes('管理员'))).toBe(true);
    expect(screen.queryByText('sensitive-internal-diagnostic')).not.toBeInTheDocument();
    expect(posts()).toHaveLength(0); expect(candidatesRequests()).toHaveLength(0);
  });
});


describe('handoff cancellation, refresh and defensive summaries', () => {
  it('cancels a closed pending confirmation, preserves selection, and requires outcome review before retry', async () => {
    let resolve!: (value: unknown) => void;
    post = () => new Promise(done => { resolve = done; });
    const completed = vi.fn();
    render(<HandoffManagement onHandoffCompleted={completed} />); await chooseOwners(); await pick('project');
    const dialog = await review(); fireEvent.click(within(dialog).getByRole('button', { name: '确认交接 1 项' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    fireEvent.click(within(dialog).getByRole('button', { name: '返回调整选择' }));
    expect(posts()[0].signal?.aborted).toBe(true);
    expect(screen.getByRole('region', { name: '已选资源' })).toHaveTextContent('1 / 100');
    expect(screen.getByRole('button', { name: '审阅交接' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('关闭窗口不会撤销');
    await act(async () => resolve({ success: true, eventId: uuid(900), count: 1 }));
    expect(completed).not.toHaveBeenCalled(); expect(screen.queryByText(/交接完成/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '已核对记录，重新审阅' }));
    expect(screen.getByRole('button', { name: '审阅交接' })).toBeEnabled();
    expect(posts()).toHaveLength(1);
  });

  it('honors refreshed recipient activation state rather than trusting a previously selected active snapshot', async () => {
    render(<HandoffManagement />); await chooseOwners(); await pick('project');
    memberPages = [[source, { ...recipient, isActive: false }, inactive, another]];
    fireEvent.click(screen.getByRole('button', { name: '刷新接收成员' }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '接收成员' })).toHaveTextContent('已停用'));
    expect(screen.getByRole('button', { name: '审阅交接' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('接收成员必须不同且已启用');
    expect(posts()).toHaveLength(0);
  });

  it('retains earlier selections through candidate-load failure and explicitly retries only the read', async () => {
    render(<HandoffManagement />); await chooseOwners(); await pick('project');
    candidates = async config => { throw failure(config, 503, 'synthetic-sensitive-diagnostics'); };
    await choose('资源类型', '资产');
    const panel = screen.getByRole('region', { name: '候选资源' });
    expect(await within(panel).findByRole('alert')).toHaveTextContent('无法加载');
    expect(screen.getByRole('region', { name: '已选资源' })).toHaveTextContent('项目甲');
    expect(screen.queryByText('synthetic-sensitive-diagnostics')).not.toBeInTheDocument();
    candidates = async () => ({ items: [records.asset], page: 1, pageSize: 30, hasMore: false });
    fireEvent.click(within(panel).getByRole('button', { name: '重试' }));
    expect(await screen.findByRole('checkbox', { name: '选择 资产 资产甲' })).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
  });

  it('emits only the five documented completion fields even if a server response contains extra internals', async () => {
    post = async () => ({ success: true, eventId: uuid(900), count: 1, internal: { token: 'synthetic-never-forward' } });
    const completed = vi.fn();
    render(<HandoffManagement onHandoffCompleted={completed} />); await chooseOwners(); await pick('project');
    const dialog = await review(); fireEvent.click(within(dialog).getByRole('button', { name: '确认交接 1 项' }));
    await waitFor(() => expect(completed).toHaveBeenCalledOnce());
    expect(Object.keys(completed.mock.calls[0][0]).sort()).toEqual(['count', 'eventId', 'fromUserId', 'success', 'toUserId']);
  });

  it('treats prototype-key event names as unknown, with no raw details or rendering exceptions', async () => {
    events = [[...['__proto__', 'constructor', 'toString'].map((type, index): IdentityEvent => ({
      id: uuid(700 + index), type, actorId: source.id, subjectId: recipient.id,
      detail: { password: 'synthetic-never-render' }, createdAt: '2026-09-06T00:00:00Z',
    }))]];
    render(<HandoffManagement />);
    const history = screen.getByRole('region', { name: '交接与审计记录' });
    await within(history).findByText('本页没有符合筛选的记录');
    fireEvent.click(within(history).getByRole('checkbox', { name: '仅显示当前页的交接记录' }));
    expect(within(history).getAllByText('其他身份事件')).toHaveLength(3);
    expect(document.body.innerHTML.includes('synthetic-never-render')).toBe(false);
  });

  it('keeps next-page navigation available when the current page has no ownership events', async () => {
    events = [[{ id: uuid(800), type: 'member.updated', actorId: source.id, subjectId: recipient.id, detail: {}, createdAt: '2026-09-06T00:00:00Z' }],
      [{ id: uuid(801), type: 'ownership.transferred', actorId: another.id, subjectId: source.id, detail: { fromUserId: source.id, toUserId: recipient.id, items: [{ type: 'project', id: records.project.id }] }, createdAt: '2026-09-06T00:00:00Z' }]];
    render(<HandoffManagement />);
    const history = screen.getByRole('region', { name: '交接与审计记录' });
    await within(history).findByText('本页没有符合筛选的记录');
    const next = within(history).getByRole('button', { name: '审计记录下一页' });
    expect(next).toBeEnabled(); fireEvent.click(next);
    expect(await within(history).findByText('所有权交接')).toBeInTheDocument();
    expect(history).toHaveTextContent('第 2 页');
  });

  it('requires a user session before reading any members, resources or audit history', async () => {
    useUserStore.getState().logout();
    render(<HandoffManagement />);
    expect(screen.getByRole('alert')).toHaveTextContent('登录管理员账号');
    expect(requests).toHaveLength(0);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });
});

describe('candidate revision terminology', () => {
  it('distinguishes concurrency revisions from content versions, including assets with no revision field', async () => {
    candidates = async config => ({
      items: [{ ...records[config.params.kind as HandoffKind], revision: config.params.kind === 'asset' ? null : 7 }],
      page: config.params.page, pageSize: 30, hasMore: false,
    });
    render(<HandoffManagement />);
    await chooseOwners();
    let table = await screen.findByRole('table', { name: '候选资源列表' });
    expect(within(table).getByRole('columnheader', { name: '状态 / 修订号' })).toBeInTheDocument();
    expect(within(table).getByText('修订号 7')).toBeInTheDocument();
    expect(within(table).queryByText('版本 7')).not.toBeInTheDocument();
    await choose('资源类型', '资产');
    table = await screen.findByRole('table', { name: '候选资源列表' });
    expect(within(table).getByText('不使用修订号')).toBeInTheDocument();
    expect(within(table).queryByText('无版本号')).not.toBeInTheDocument();
    expect(posts()).toHaveLength(0);
  });
});
