import { createHash } from 'node:crypto';
import { AxiosError, type AxiosRequestConfig, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SkillsPage } from '../src/pages/SkillsPage';
import { api } from '../src/api';
import { useUserStore } from '../src/store';

// Keep the page, feature API and shared authentication interceptors real. Only the
// transport is replaced; no model, external service or live backend is contacted.
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const versionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const oldVersionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const copyId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const preferenceId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const createdAt = '2026-09-06T00:00:00.000Z';
const labels = ['适用条件', '输入素材要求', '场景规划方法', '产品保持规则', '生成策略', '精修策略', '检查清单', '输出结构'];
const documentRules = {
  applicability: ['用于商品主图'], inputRequirements: ['需要产品正面图'], planningMethod: ['先确认构图'],
  productPreservation: ['保留商标'], generationStrategy: ['先出试样'], refinementStrategy: ['只修改背景'],
  checklist: ['核对颜色'], outputStructure: ['输出主图和说明'],
};
const content = { name: '主图规则', description: '保留真实产品信息', document: documentRules };
const row = (patch: Record<string, unknown> = {}) => ({
  id, ownerId: owner, createdById: owner, name: content.name, description: content.description, revision: 5,
  sourceSkillId: null, sourceVersionId: null, sourcePackageHash: null, archivedAt: null, createdAt, updatedAt: createdAt, ...patch,
});
const version = (patch: Record<string, unknown> = {}) => ({ id: versionId, skillId: id, number: 2, ...content, createdById: owner, createdAt, ...patch });
const detail = (patch: Record<string, unknown> = {}) => ({ ...row(), currentVersion: version(), ...patch });
const preference = (patch: Record<string, unknown> = {}) => ({ id: preferenceId, ownerId: owner, name: '背景风格', rule: '使用浅色背景', revision: 3, createdAt, updatedAt: createdAt, ...patch });
const page = (items: unknown[] = [row()], number = 1, hasMore = false) => ({ items, page: number, pageSize: 20, hasMore });
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key])).join(',') + '}';
  return JSON.stringify(value);
}
function skillPackage(selectedId = oldVersionId, number = 1) {
  const payload = { format: 'personal-skill', schemaVersion: 1, source: { skillId: id, versionId: selectedId, versionNumber: number }, skill: { ...content, document: { ...documentRules }, name: number === 1 ? '旧版规则' : content.name } };
  return { ...payload, digest: createHash('sha256').update(canonical(payload)).digest('hex') };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
type Reply = { data: unknown; status?: number };
type Request = { method: string; url: string; params: AxiosRequestConfig['params']; body: unknown; config: InternalAxiosRequestConfig };
const handlers = new Map<string, (request: Request) => Reply | Promise<Reply>>();
let requests: Request[];
let originalAdapter = api.defaults.adapter;
let downloads: Array<{ name: string; href: string }>;
let createURL: ReturnType<typeof vi.fn>;
let revokeURL: ReturnType<typeof vi.fn>;
const originalCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
const originalRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
function respond(method: string, url: string, data: unknown, status = 200) {
  handlers.set(`${method} ${url}`, () => ({ data, status }));
}
function sent(method: string, url: string) { return requests.filter(request => request.method === method && request.url === url); }
function mount() { return render(<SkillsPage />); }
async function openDetails() {
  fireEvent.click(await screen.findByRole('button', { name: '查看主图规则' }));
  const dialog = await screen.findByRole('dialog', { name: '技能详情' });
  await within(dialog).findByText('保留商标');
  return dialog;
}
function fillSkill(dialog: HTMLElement) {
  fireEvent.change(within(dialog).getByRole('textbox', { name: '技能名称' }), { target: { value: content.name } });
  fireEvent.change(within(dialog).getByRole('textbox', { name: '技能说明' }), { target: { value: content.description } });
  labels.forEach((label, i) => fireEvent.change(within(dialog).getByRole('textbox', { name: label }), { target: { value: Object.values(documentRules)[i].join('\n') } }));
}
async function openPreferences() {
  fireEvent.click(screen.getByRole('button', { name: '长期偏好' }));
  await screen.findByRole('heading', { name: '背景风格' });
}
async function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsText(blob); });
}

beforeEach(() => {
  requests = []; downloads = []; handlers.clear();
  if (!originalScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: () => {} });
  useUserStore.setState({ userId: owner, token: 'owner-session', roles: ['operator'] });
  createURL = vi.fn(() => 'blob:skills-local-download'); revokeURL = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeURL });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push({ name: this.download, href: this.href }); });
  originalAdapter = api.defaults.adapter;
  api.defaults.adapter = async config => {
    const request: Request = { method: config.method!, url: config.url!, params: config.params, body: typeof config.data === 'string' ? JSON.parse(config.data) : config.data, config };
    requests.push(request);
    const handler = handlers.get(`${request.method} ${request.url}`);
    if (!handler) throw new Error(`Unexpected local test request: ${request.method} ${request.url}`);
    const reply = await handler(request);
    const response = { data: reply.data, status: reply.status ?? 200, statusText: '', headers: {}, config };
    if (response.status >= 400) throw new AxiosError('request failed', undefined, config, undefined, response);
    return response;
  };
  respond('get', '/skills', page()); respond('get', `/skills/${id}`, detail());
  respond('get', `/skills/${id}/versions`, page([version(), version({ id: oldVersionId, number: 1, name: '旧版规则' })]));
  respond('get', `/skills/${id}/versions/${oldVersionId}`, version({ id: oldVersionId, number: 1, name: '旧版规则' }));
  respond('get', '/skills/preferences', page([preference()])); respond('get', `/skills/preferences/${preferenceId}`, preference());
});
afterEach(() => {
  cleanup(); api.defaults.adapter = originalAdapter;
  useUserStore.setState({ userId: null, token: null, roles: [] });
  for (const [name, descriptor] of [['createObjectURL', originalCreate], ['revokeObjectURL', originalRevoke]] as const) {
    if (descriptor) Object.defineProperty(URL, name, descriptor); else Reflect.deleteProperty(URL, name);
  }
  if (!originalScroll) Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  vi.restoreAllMocks();
});

describe('个人技能库的真实请求边界', () => {
  it('只按服务器分页读取允许的技能，不发送所有者筛选或读取偏好', async () => {
    respond('get', '/skills', page([row()], 1, true)); mount();
    await screen.findByRole('heading', { name: '主图规则' });
    expect(sent('get', '/skills')[0].params).toEqual({ page: 1, pageSize: 20, archived: 'exclude' });
    expect(sent('get', '/skills')[0].config.headers.get('Authorization')).toBe('Bearer owner-session');
    expect(sent('get', '/skills/preferences')).toHaveLength(0);
    respond('get', '/skills', page([row({ id: copyId, name: '第二页规则' })], 2));
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findByRole('heading', { name: '第二页规则' });
    expect(screen.queryByRole('heading', { name: '主图规则' })).not.toBeInTheDocument();
    expect(sent('get', '/skills')[1].params).toEqual({ page: 2, pageSize: 20, archived: 'exclude' });
  });

  it('无登录会话时不发请求', () => {
    useUserStore.setState({ userId: null, token: null }); mount();
    expect(screen.getByRole('heading', { name: '请先登录' })).toBeInTheDocument(); expect(requests).toHaveLength(0);
  });

  it('管理员直接显示服务器授权列表并保持所有者信息只读', async () => {
    useUserStore.setState({ roles: ['admin'] });
    respond('get', '/skills', page([row({ ownerId: other })])); respond('get', `/skills/${id}`, detail({ ownerId: other }));
    mount(); const dialog = await openDetails();
    expect(within(dialog).getByText(other)).toBeInTheDocument();
    expect(within(dialog).queryByRole('textbox', { name: /所有者/ })).not.toBeInTheDocument();
    expect(requests.every(request => !request.url.includes(other))).toBe(true);
    expect(screen.queryByRole('button', { name: /应用到|分享/ })).not.toBeInTheDocument();
  });

  it('用八个逐行字段创建声明式文档，只提交内容字段', async () => {
    respond('post', '/skills', detail({ revision: 1, currentVersion: version({ number: 1 }) }), 201); mount();
    fireEvent.click(screen.getByRole('button', { name: '新建技能' }));
    const dialog = screen.getByRole('dialog', { name: '新建技能' }); fillSkill(dialog);
    fireEvent.change(within(dialog).getByRole('textbox', { name: '检查清单' }), { target: { value: '核对颜色\n核对商标' } });
    expect(within(dialog).getByText(/1–16 条/)).toBeInTheDocument();
    expect(within(dialog).getByText(/48 KiB/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '创建技能' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent('post', '/skills')).toHaveLength(1);
    expect(sent('post', '/skills')[0].body).toEqual({ ...content, document: { ...documentRules, checklist: ['核对颜色', '核对商标'] } });
    expect(await screen.findByText(/技能已创建/)).toBeInTheDocument();
  });

  it('编辑保留草稿并锁住冲突写入，明确重读后用新的 revision 创建版本', async () => {
    respond('patch', `/skills/${id}`, { error: 'Revision conflict; reload before saving' }, 409); mount(); await openDetails();
    fireEvent.click(screen.getByRole('button', { name: '编辑并新建版本' }));
    let dialog = screen.getByRole('dialog', { name: '编辑技能' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '技能名称' }), { target: { value: '我的修改' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存为新版本' }));
    await within(dialog).findByText(/内容已发生变化/);
    expect(within(dialog).getByRole('textbox', { name: '技能名称' })).toHaveValue('我的修改');
    expect(within(dialog).getByRole('button', { name: '保存为新版本' })).toBeDisabled();
    expect(sent('patch', `/skills/${id}`)[0].body).toEqual({ ...content, name: '我的修改', revision: 5 });
    respond('get', `/skills/${id}`, detail({ revision: 6, name: '服务器新内容', currentVersion: version({ name: '服务器新内容', number: 3 }) }));
    fireEvent.click(within(dialog).getByRole('button', { name: '重新读取并放弃草稿' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: '技能名称' })).toHaveValue('服务器新内容'));
    dialog = screen.getByRole('dialog', { name: '编辑技能' });
    respond('patch', `/skills/${id}`, detail({ revision: 7, currentVersion: version({ number: 4 }) }));
    fireEvent.click(within(dialog).getByRole('button', { name: '保存为新版本' }));
    await screen.findByRole('dialog', { name: '技能详情' });
    expect(sent('patch', `/skills/${id}`)).toHaveLength(2);
    expect(sent('patch', `/skills/${id}`)[1].body).toEqual({ ...content, name: '服务器新内容', revision: 6 });
  });

  it('归档需要确认并发送 revision，不删除内容版本', async () => {
    respond('delete', `/skills/${id}`, detail({ archivedAt: createdAt, revision: 6 })); mount(); await openDetails();
    fireEvent.click(screen.getByRole('button', { name: '归档技能' }));
    expect(sent('delete', `/skills/${id}`)).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '确认归档' }));
    await waitFor(() => expect(sent('delete', `/skills/${id}`)).toHaveLength(1));
    expect(sent('delete', `/skills/${id}`)[0].body).toEqual({ revision: 5 });
  });

  it('已归档详情允许读取和恢复但禁止编辑', async () => {
    respond('get', `/skills/${id}`, detail({ archivedAt: createdAt })); respond('post', `/skills/${id}/restore`, detail({ revision: 6 }));
    mount(); await openDetails();
    expect(screen.queryByRole('button', { name: '编辑并新建版本' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '恢复技能' })); fireEvent.click(screen.getByRole('button', { name: '确认恢复' }));
    await waitFor(() => expect(sent('post', `/skills/${id}/restore`)).toHaveLength(1));
    expect(sent('post', `/skills/${id}/restore`)[0].body).toEqual({ revision: 5 });
  });

  it('读取历史版本并准确导出所选版本，下载后清理对象网址', async () => {
    const exported = skillPackage(); respond('get', `/skills/${id}/export`, exported); mount(); await openDetails();
    fireEvent.click(screen.getByRole('button', { name: '历史版本' }));
    fireEvent.click(await screen.findByRole('button', { name: '预览版本 1' }));
    await screen.findByRole('heading', { name: '旧版规则' });
    expect(sent('get', `/skills/${id}/versions`)[0].params).toEqual({ page: 1, pageSize: 20 });
    expect(sent('get', `/skills/${id}/versions/${oldVersionId}`)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '导出此版本' }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(sent('get', `/skills/${id}/export`)[0].params).toEqual({ versionId: oldVersionId });
    expect(JSON.parse(await blobText(createURL.mock.calls[0][0]))).toEqual(exported);
    expect(downloads[0].name).toContain('1.json');
    await waitFor(() => expect(revokeURL).toHaveBeenCalledWith('blob:skills-local-download'));
    expect(document.querySelector('a[download]')).not.toBeInTheDocument();
  });

  it('导出响应版本不匹配时不下载', async () => {
    respond('get', `/skills/${id}/export`, skillPackage()); mount(); await openDetails();
    fireEvent.click(screen.getByRole('button', { name: '导出此版本' }));
    await screen.findByText(/导出版本与所选版本不一致/); expect(createURL).not.toHaveBeenCalled();
  });

  it('导入原始 JSON 为独立副本，仅向 imports 发送一次，来源不触发读取', async () => {
    const imported = skillPackage();
    respond('post', '/skills/imports', detail({ id: copyId, name: '旧版规则', revision: 1, sourceSkillId: id, sourceVersionId: oldVersionId, sourcePackageHash: imported.digest,
      currentVersion: version({ id: preferenceId, skillId: copyId, number: 1, name: '旧版规则' }) }), 201);
    mount(); fireEvent.click(screen.getByRole('button', { name: '导入副本' }));
    const dialog = screen.getByRole('dialog', { name: '导入独立副本' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '技能包 JSON' }), { target: { value: JSON.stringify(imported, null, 2) } });
    fireEvent.click(within(dialog).getByRole('button', { name: '校验并导入副本' }));
    await screen.findByText(/独立副本已创建/);
    expect(sent('post', '/skills/imports')[0].body).toEqual(imported);
    expect(requests.filter(request => request.method !== 'get')).toHaveLength(1);
    expect(requests.some(request => request.url.includes(id))).toBe(false);
  });

  it('副本来源只读展示，不把来源标识当作分享链接', async () => {
    const imported = skillPackage();
    respond('get', `/skills/${id}`, detail({ sourceSkillId: copyId, sourceVersionId: oldVersionId, sourcePackageHash: imported.digest }));
    mount(); const dialog = await openDetails();
    expect(within(dialog).getByText(copyId)).toBeInTheDocument(); expect(within(dialog).getByText(oldVersionId)).toBeInTheDocument();
    expect(within(dialog).getByText(/不会自动同步/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('link')).not.toBeInTheDocument();
    expect(requests.some(request => request.url.includes(copyId))).toBe(false);
  });

  it('无效 JSON、脚本及未知包字段在发送前阻止，服务器摘要拒绝保持草稿', async () => {
    mount(); fireEvent.click(screen.getByRole('button', { name: '导入副本' }));
    const dialog = screen.getByRole('dialog'); const input = within(dialog).getByRole('textbox', { name: '技能包 JSON' });
    const submit = within(dialog).getByRole('button', { name: '校验并导入副本' });
    fireEvent.change(input, { target: { value: '{broken' } }); fireEvent.click(submit);
    await within(dialog).findByRole('alert'); expect(sent('post', '/skills/imports')).toHaveLength(0);
    fireEvent.change(input, { target: { value: JSON.stringify({ ...skillPackage(), ownerId: other }) } }); fireEvent.click(submit);
    await within(dialog).findByText(/包含不支持的字段/);
    expect(sent('post', '/skills/imports')).toHaveLength(0);
    const scriptPackage = skillPackage(); scriptPackage.skill.document.checklist = ['<script>alert(1)</script>'];
    fireEvent.change(input, { target: { value: JSON.stringify(scriptPackage) } }); fireEvent.click(submit);
    await within(dialog).findByText(/只能填写声明式文本/);
    expect(sent('post', '/skills/imports')).toHaveLength(0);
    const source = JSON.stringify(skillPackage());
    respond('post', '/skills/imports', { error: 'Skill package digest does not match its declared content' }, 400);
    fireEvent.change(input, { target: { value: source } }); fireEvent.click(submit);
    await within(dialog).findByText(/技能包摘要与内容不一致/); expect(input).toHaveValue(source);
    expect(sent('post', '/skills/imports')).toHaveLength(1);
  });

  it('Escape 关闭长编辑弹窗，保留页面操作并恢复触发器焦点', async () => {
    mount(); const trigger = screen.getByRole('button', { name: '新建技能' }); trigger.focus(); fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/建议在电脑上编辑/)).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: '输出结构' })).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus()); expect(sent('post', '/skills')).toHaveLength(0);
  });

  it('显示加载、空态与可重试错误，刷新失败仅保留标记的旧列表', async () => {
    const pending = deferred<Reply>(); handlers.set('get /skills', () => pending.promise); mount();
    expect(screen.getByText('正在加载技能列表')).toBeInTheDocument();
    await act(async () => { pending.resolve({ data: page([]) }); });
    await screen.findByRole('heading', { name: '暂无技能' });
    respond('get', '/skills', { error: 'offline' }, 503); fireEvent.click(screen.getByRole('button', { name: '刷新技能' }));
    await screen.findByRole('heading', { name: '无法加载技能' });
    respond('get', '/skills', page()); fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByRole('heading', { name: '主图规则' });
    respond('get', '/skills', { error: 'offline' }, 503); fireEvent.click(screen.getByRole('button', { name: '刷新技能' }));
    await screen.findByText(/上次读取/);
    expect(screen.getByRole('button', { name: '查看主图规则' })).toBeDisabled();
  });

  it('权限错误移除旧列表，而不是把被撤销的数据留在页面', async () => {
    mount(); await screen.findByRole('heading', { name: '主图规则' });
    respond('get', '/skills', { error: 'forbidden' }, 403); fireEvent.click(screen.getByRole('button', { name: '刷新技能' }));
    await screen.findByRole('heading', { name: '无法加载技能' });
    expect(screen.queryByRole('heading', { name: '主图规则' })).not.toBeInTheDocument();
  });
});

describe('当前会话隔离', () => {
  it('账号切换同步取消旧列表，迟到数据不进入新账号', async () => {
    const pending = deferred<Reply>(); handlers.set('get /skills', () => pending.promise); mount();
    await waitFor(() => expect(sent('get', '/skills')).toHaveLength(1)); const old = sent('get', '/skills')[0];
    respond('get', '/skills', page([row({ name: '新账号规则', ownerId: other })]));
    act(() => useUserStore.setState({ userId: other, token: 'other-session' }));
    expect(old.config.signal?.aborted).toBe(true); await screen.findByRole('heading', { name: '新账号规则' });
    await act(async () => pending.resolve({ data: page([row({ name: '旧会话秘密' })]) }));
    expect(screen.queryByText('旧会话秘密')).not.toBeInTheDocument();
    expect(sent('get', '/skills')[1].config.headers.get('Authorization')).toBe('Bearer other-session');
  });

  it('同用户换令牌以及同一批更新 A→B→A 也清空草稿和导入内容', async () => {
    mount(); await screen.findByRole('heading', { name: '主图规则' });
    fireEvent.click(screen.getByRole('button', { name: '导入副本' }));
    fireEvent.change(screen.getByRole('textbox', { name: '技能包 JSON' }), { target: { value: '私人包内容' } });
    act(() => { useUserStore.setState({ userId: other, token: 'other-session' }); useUserStore.setState({ userId: owner, token: 'owner-session' }); });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '新建技能' }));
    fireEvent.change(screen.getByRole('textbox', { name: '技能名称' }), { target: { value: '私人草稿' } });
    act(() => useUserStore.setState({ token: 'rotated-owner-session' }));
    await waitFor(() => expect(screen.queryByDisplayValue('私人草稿')).not.toBeInTheDocument());
  });

  it('切换会话时取消详情与导出，旧包不创建下载网址', async () => {
    const pending = deferred<Reply>(); handlers.set(`get /skills/${id}/export`, () => pending.promise); mount(); await openDetails();
    fireEvent.click(screen.getByRole('button', { name: '导出此版本' }));
    await waitFor(() => expect(sent('get', `/skills/${id}/export`)).toHaveLength(1));
    respond('get', '/skills', page([])); act(() => useUserStore.setState({ userId: other, token: 'other-session' }));
    expect(sent('get', `/skills/${id}/export`)[0].config.signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ data: skillPackage(versionId, 2) }));
    expect(createURL).not.toHaveBeenCalled(); expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('关闭或换账号时取消未完成导入，不把旧成功通知写进新会话', async () => {
    const pending = deferred<Reply>(); handlers.set('post /skills/imports', () => pending.promise); mount();
    fireEvent.click(screen.getByRole('button', { name: '导入副本' }));
    fireEvent.change(screen.getByRole('textbox', { name: '技能包 JSON' }), { target: { value: JSON.stringify(skillPackage()) } });
    fireEvent.click(screen.getByRole('button', { name: '校验并导入副本' }));
    await waitFor(() => expect(sent('post', '/skills/imports')).toHaveLength(1));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(sent('post', '/skills/imports')[0].config.signal?.aborted).toBe(true);
    act(() => useUserStore.setState({ userId: other, token: 'other-session' }));
    await act(async () => pending.resolve({ data: detail({ name: '旧账号导入秘密' }) }));
    expect(screen.queryByText(/独立副本已创建|旧账号导入秘密/)).not.toBeInTheDocument();
  });
});

describe('只手工保存的长期偏好', () => {
  it('必须主动确认才可创建，更改确认后的文本会取消确认', async () => {
    respond('post', '/skills/preferences', preference(), 201); mount(); await openPreferences();
    expect(screen.queryByText('建议保存的偏好')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '新增偏好' })); const dialog = screen.getByRole('dialog', { name: '新增长期偏好' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '偏好名称' }), { target: { value: '背景风格' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '偏好规则' }), { target: { value: '使用浅色背景' } });
    const save = within(dialog).getByRole('button', { name: '确认保存偏好' });
    expect(save).toBeDisabled(); fireEvent.click(save); fireEvent.submit(dialog.querySelector('form')!); expect(sent('post', '/skills/preferences')).toHaveLength(0);
    const confirm = within(dialog).getByRole('checkbox', { name: /我确认将以上规则保存为长期偏好/ });
    fireEvent.click(confirm); expect(save).toBeEnabled();
    fireEvent.change(within(dialog).getByRole('textbox', { name: '偏好规则' }), { target: { value: '保持浅色背景' } });
    expect(confirm).not.toBeChecked(); expect(save).toBeDisabled(); fireEvent.click(confirm); fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent('post', '/skills/preferences')[0].body).toEqual({ name: '背景风格', rule: '保持浅色背景', confirmed: true });
  });

  it('可读、编辑偏好并提交本人最新 revision 和显式确认', async () => {
    respond('patch', `/skills/preferences/${preferenceId}`, preference({ revision: 4, rule: '使用纯白背景' })); mount(); await openPreferences();
    expect(screen.getByText('使用浅色背景')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '编辑背景风格' })); const dialog = await screen.findByRole('dialog', { name: '编辑长期偏好' });
    const input = await within(dialog).findByRole('textbox', { name: '偏好规则' });
    expect(sent('get', `/skills/preferences/${preferenceId}`)).toHaveLength(1);
    fireEvent.change(input, { target: { value: '使用纯白背景' } });
    expect(within(dialog).getByRole('checkbox')).not.toBeChecked(); fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: '确认保存偏好' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent('patch', `/skills/preferences/${preferenceId}`)[0].body).toEqual({ name: '背景风格', rule: '使用纯白背景', revision: 3, confirmed: true });
  });

  it('偏好冲突不静默保存，重读后必须再次确认', async () => {
    respond('patch', `/skills/preferences/${preferenceId}`, { error: 'Revision conflict; reload before saving' }, 409); mount(); await openPreferences();
    fireEvent.click(screen.getByRole('button', { name: '编辑背景风格' })); let dialog = await screen.findByRole('dialog', { name: '编辑长期偏好' });
    await within(dialog).findByRole('textbox', { name: '偏好规则' });
    fireEvent.click(within(dialog).getByRole('checkbox')); fireEvent.click(within(dialog).getByRole('button', { name: '确认保存偏好' }));
    await within(dialog).findByText(/内容已发生变化/);
    expect(within(dialog).getByRole('button', { name: '确认保存偏好' })).toBeDisabled();
    respond('get', `/skills/preferences/${preferenceId}`, preference({ revision: 4, rule: '服务器偏好' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '重新读取并放弃草稿' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: '偏好规则' })).toHaveValue('服务器偏好'));
    dialog = screen.getByRole('dialog'); expect(within(dialog).getByRole('checkbox')).not.toBeChecked();
    expect(sent('patch', `/skills/preferences/${preferenceId}`)).toHaveLength(1);
  });

  it('删除偏好使用明确确认和 revision 请求体，且管理员不读取别人偏好', async () => {
    useUserStore.setState({ roles: ['admin'] }); respond('delete', `/skills/preferences/${preferenceId}`, undefined, 204); mount(); await openPreferences();
    expect(sent('get', '/skills/preferences')[0].params).toEqual({ page: 1, pageSize: 20 });
    fireEvent.click(screen.getByRole('button', { name: '删除背景风格' }));
    const dialog = await screen.findByRole('dialog', { name: '删除长期偏好' });
    await within(dialog).findByText('使用浅色背景'); expect(sent('delete', `/skills/preferences/${preferenceId}`)).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除偏好' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent('delete', `/skills/preferences/${preferenceId}`)[0].body).toEqual({ revision: 3 });
    expect(requests.every(request => !request.params?.ownerId && !request.url.includes(other))).toBe(true);
  });

  it('偏好列表错误与空态可重试，分页只读取当前页', async () => {
    respond('get', '/skills/preferences', { error: 'unavailable' }, 503); mount(); fireEvent.click(screen.getByRole('button', { name: '长期偏好' }));
    await screen.findByRole('heading', { name: '无法加载偏好' });
    respond('get', '/skills/preferences', page([])); fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await screen.findByRole('heading', { name: '暂无长期偏好' });
    respond('get', '/skills/preferences', page([preference()], 1, true)); fireEvent.click(screen.getByRole('button', { name: '刷新偏好' }));
    await screen.findByRole('heading', { name: '背景风格' });
    respond('get', '/skills/preferences', page([preference({ id: copyId, name: '另一条偏好' })], 2)); fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findByRole('heading', { name: '另一条偏好' });
    expect(sent('get', '/skills/preferences')[sent('get', '/skills/preferences').length - 1]?.params).toEqual({ page: 2, pageSize: 20 });
  });
});





describe('分页、焦点及迟到请求的补充边界', () => {
  it('归档筛选只改变服务器查询并重置页码，保留真实 Radix 键盘操作', async () => {
    respond('get', '/skills', page([row()], 1, true)); mount(); await screen.findByRole('heading', { name: '主图规则' });
    respond('get', '/skills', page([row({ name: '第二页' })], 2)); fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findByRole('heading', { name: '第二页' });
    respond('get', '/skills', page([row({ name: '归档规则', archivedAt: createdAt })]));
    fireEvent.keyDown(screen.getByRole('combobox', { name: '技能状态' }), { key: 'ArrowDown' });
    fireEvent.keyDown(await screen.findByRole('option', { name: '已归档' }), { key: 'Enter' });
    await screen.findByRole('heading', { name: '归档规则' });
    expect(sent('get', '/skills')[2].params).toEqual({ page: 1, pageSize: 20, archived: 'only' });
    expect(screen.queryByRole('heading', { name: '第二页' })).not.toBeInTheDocument();
  });

  it('历史版本按服务器分页，不把版本号或 revision 作为页码', async () => {
    respond('get', `/skills/${id}/versions`, page([version()], 1, true)); mount(); const dialog = await openDetails();
    fireEvent.click(within(dialog).getByRole('button', { name: '历史版本' })); await screen.findByRole('button', { name: '预览版本 2' });
    respond('get', `/skills/${id}/versions`, page([version({ id: oldVersionId, number: 1 })], 2));
    fireEvent.click(within(screen.getByRole('navigation', { name: '历史版本分页' })).getByRole('button', { name: '下一页' }));
    await screen.findByRole('button', { name: '预览版本 1' });
    expect(sent('get', `/skills/${id}/versions`)[1].params).toEqual({ page: 2, pageSize: 20 });
    expect(screen.queryByRole('button', { name: '预览版本 2' })).not.toBeInTheDocument();
  });

  it('切换所选历史版本取消前一次读取，迟到旧内容不会取代当前预览', async () => {
    const pending = deferred<Reply>(); handlers.set(`get /skills/${id}/versions/${oldVersionId}`, () => pending.promise);
    respond('get', `/skills/${id}/versions/${versionId}`, version());
    mount(); const dialog = await openDetails(); fireEvent.click(within(dialog).getByRole('button', { name: '历史版本' }));
    fireEvent.click(await screen.findByRole('button', { name: '预览版本 1' }));
    await waitFor(() => expect(sent('get', `/skills/${id}/versions/${oldVersionId}`)).toHaveLength(1));
    expect(screen.getByRole('button', { name: '导出此版本' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '预览版本 2' }));
    await within(dialog).findByRole('heading', { name: '主图规则' });
    expect(sent('get', `/skills/${id}/versions/${oldVersionId}`)[0].config.signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ data: version({ id: oldVersionId, number: 1, name: '迟到的旧版秘密' }) }));
    expect(screen.queryByText('迟到的旧版秘密')).not.toBeInTheDocument();
  });

  it('关闭尚在加载的详情会取消读取，不复活已经关闭的对话框', async () => {
    const pending = deferred<Reply>(); handlers.set(`get /skills/${id}`, () => pending.promise); mount();
    fireEvent.click(await screen.findByRole('button', { name: '查看主图规则' }));
    await waitFor(() => expect(sent('get', `/skills/${id}`)).toHaveLength(1));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(sent('get', `/skills/${id}`)[0].config.signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ data: detail() })); expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('新建提交阻止重复点击，会话变更后迟到结果不能发布旧账号成功通知', async () => {
    const pending = deferred<Reply>(); handlers.set('post /skills', () => pending.promise); mount();
    fireEvent.click(screen.getByRole('button', { name: '新建技能' })); const dialog = screen.getByRole('dialog'); fillSkill(dialog);
    const save = within(dialog).getByRole('button', { name: '创建技能' }); fireEvent.click(save); fireEvent.click(save);
    await waitFor(() => expect(sent('post', '/skills')).toHaveLength(1)); expect(save).toBeDisabled();
    respond('get', '/skills', page([])); act(() => useUserStore.setState({ userId: other, token: 'other-session' }));
    expect(sent('post', '/skills')[0].config.signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ data: detail({ name: '旧账号新建秘密' }) }));
    expect(screen.queryByText(/技能已创建|旧账号新建秘密/)).not.toBeInTheDocument();
  });

  it('偏好保存也遵守会话 epoch，旧确认和迟到结果不进入新账号', async () => {
    const pending = deferred<Reply>(); handlers.set(`patch /skills/preferences/${preferenceId}`, () => pending.promise); mount(); await openPreferences();
    fireEvent.click(screen.getByRole('button', { name: '编辑背景风格' }));
    await screen.findByRole('textbox', { name: '偏好规则' }); fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '确认保存偏好' }));
    await waitFor(() => expect(sent('patch', `/skills/preferences/${preferenceId}`)).toHaveLength(1));
    respond('get', '/skills/preferences', page([])); act(() => useUserStore.setState({ userId: other, token: 'other-session' }));
    expect(sent('patch', `/skills/preferences/${preferenceId}`)[0].config.signal?.aborted).toBe(true);
    await act(async () => pending.resolve({ data: preference({ name: '旧账号偏好秘密' }) }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(screen.queryByText(/已明确确认并保存|旧账号偏好秘密/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '长期偏好' })); await screen.findByRole('heading', { name: '暂无长期偏好' });
  });

  it('归档冲突锁住重复操作，明确重读后使用新 revision 而不是内容版本号', async () => {
    respond('delete', `/skills/${id}`, { error: 'Revision conflict; reload before saving' }, 409); mount(); await openDetails();
    fireEvent.click(screen.getByRole('button', { name: '归档技能' })); fireEvent.click(screen.getByRole('button', { name: '确认归档' }));
    await screen.findByText(/内容已发生变化/); expect(screen.getByRole('button', { name: '确认归档' })).toBeDisabled();
    respond('get', `/skills/${id}`, detail({ revision: 6 })); fireEvent.click(screen.getByRole('button', { name: '重新读取并放弃草稿' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '归档技能' })).toBeEnabled());
    respond('delete', `/skills/${id}`, detail({ revision: 7, archivedAt: createdAt }));
    fireEvent.click(screen.getByRole('button', { name: '归档技能' })); fireEvent.click(screen.getByRole('button', { name: '确认归档' }));
    await waitFor(() => expect(sent('delete', `/skills/${id}`)).toHaveLength(2));
    expect(sent('delete', `/skills/${id}`)[1].body).toEqual({ revision: 6 });
  });

  it('删除偏好冲突后仍需核对新内容并再次明确确认删除', async () => {
    respond('delete', `/skills/preferences/${preferenceId}`, { error: 'Revision conflict; reload before saving' }, 409); mount(); await openPreferences();
    fireEvent.click(screen.getByRole('button', { name: '删除背景风格' })); await screen.findByRole('dialog', { name: '删除长期偏好' });
    const dialog = screen.getByRole('dialog'); await within(dialog).findByText('使用浅色背景');
    fireEvent.click(screen.getByRole('button', { name: '确认删除偏好' })); await screen.findByText(/内容已发生变化/);
    expect(screen.getByRole('button', { name: '确认删除偏好' })).toBeDisabled();
    respond('get', `/skills/preferences/${preferenceId}`, preference({ revision: 4, rule: '改用暖色背景' }));
    fireEvent.click(screen.getByRole('button', { name: '重新读取并放弃草稿' })); await screen.findByText('改用暖色背景');
    expect(sent('delete', `/skills/preferences/${preferenceId}`)).toHaveLength(1);
    respond('delete', `/skills/preferences/${preferenceId}`, undefined, 204);
    fireEvent.click(screen.getByRole('button', { name: '确认删除偏好' }));
    await waitFor(() => expect(sent('delete', `/skills/preferences/${preferenceId}`)).toHaveLength(2));
    expect(sent('delete', `/skills/preferences/${preferenceId}`)[1].body).toEqual({ revision: 4 });
  });

  it('长表单失败将焦点送到错误摘要，屏幕与键盘用户能找到修正原因', async () => {
    mount(); fireEvent.click(screen.getByRole('button', { name: '新建技能' })); const dialog = screen.getByRole('dialog'); fillSkill(dialog);
    fireEvent.change(within(dialog).getByRole('textbox', { name: '检查清单' }), { target: { value: '字'.repeat(513) } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建技能' }));
    await within(dialog).findByText(/检查清单须为/);
    expect(within(dialog).getByRole('region', { name: '操作错误摘要' })).toHaveFocus();
    expect(sent('post', '/skills')).toHaveLength(0);
  });
});

it('管理员角色撤销即清空其他所有者的详情，并取消同令牌下的旧请求', async () => {
  useUserStore.setState({ roles: ['admin'] });
  respond('get', '/skills', page([row({ ownerId: other })]));
  const pending = deferred<Reply>(); handlers.set(`get /skills/${id}`, () => pending.promise);
  mount(); fireEvent.click(await screen.findByRole('button', { name: '查看主图规则' }));
  await waitFor(() => expect(sent('get', `/skills/${id}`)).toHaveLength(1));
  respond('get', '/skills', page([])); act(() => useUserStore.setState({ roles: ['operator'] }));
  expect(sent('get', `/skills/${id}`)[0].config.signal?.aborted).toBe(true);
  await act(async () => pending.resolve({ data: detail({ ownerId: other, name: '已撤销管理权限的秘密' }) }));
  await screen.findByRole('heading', { name: '暂无技能' });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(screen.queryByText('已撤销管理权限的秘密')).not.toBeInTheDocument();
});
