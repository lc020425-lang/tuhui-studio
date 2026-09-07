import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { useAdminStore, useUserStore } from '../src/store';
import { CreationDirtyContext, useCreationDirtyRegistry } from '../src/features/creation/dirtyRegistry';
import { ImageTaskContractEditor } from '../src/features/samples/ImageTaskContractEditor';
import { getImageTaskConfig, saveImageTaskContract } from '../src/features/samples/api';
import type { ImageTaskConfig } from '../src/features/samples/types';

const endpoint = '/config/admin/image-tasks';
const originalAdapter = api.defaults.adapter;
const configuration = (): ImageTaskConfig => ({ revision: 'revision-one', providers: [
  { provider: 'declared', label: '人工声明供应商', active: false, apiKeyConfigured: false, apiProtocol: 'openai-images', models: [
    { model: 'image-model', hasImageInput: true, contract: null },
    { model: 'gpt-image-name-is-not-capability', hasImageInput: false, contract: null },
  ] },
  { provider: 'unsupported', label: '其他协议供应商', active: true, apiKeyConfigured: true, apiProtocol: 'openai-chat', models: [{ model: 'other', hasImageInput: true, contract: null }] },
] });
let snapshot: ImageTaskConfig;
let calls: InternalAxiosRequestConfig[];
let getReply: (() => Promise<ImageTaskConfig>) | null;
let status: number;
beforeEach(() => {
  snapshot = configuration(); calls = []; getReply = null; status = 200;
  useUserStore.setState({ token: 'isolated-user', userId: 'owner', roles: ['admin'], permissions: null });
  useAdminStore.setState({ token: 'isolated-admin', username: 'admin' });
  const adapter: AxiosAdapter = async config => {
    calls.push(config);
    if (config.url !== endpoint) throw new AxiosError('Unexpected isolated request', 'ERR_NETWORK', config);
    let data = snapshot;
    if (config.method === 'get' && getReply) data = await getReply();
    if (config.method === 'put') {
      const body = JSON.parse(config.data);
      data = { ...snapshot, revision: 'revision-two', providers: snapshot.providers.map(provider => provider.provider === body.provider ? { ...provider, models: provider.models.map(model => model.model === body.model ? { ...model, contract: body.contract } : model) } : provider) };
    }
    const response = { data, status, statusText: 'fixture', headers: {}, config };
    if (status >= 400) throw new AxiosError('fixture failure', 'ERR_BAD_RESPONSE', config, undefined, response);
    return response;
  };
  api.defaults.adapter = adapter;
});
afterEach(() => { cleanup(); api.defaults.adapter = originalAdapter; });
const save = () => screen.getByRole('button', { name: '保存图片任务契约' });
async function mount() { const mounted = render(<ImageTaskContractEditor />); await waitFor(() => expect(save()).toBeEnabled()); return mounted; }

describe('administrator image task contract (no providers called)', () => {
  it('uses the dedicated endpoint and whitelists revision-bound contract fields without credentials or capabilities', async () => {
    const signal = new AbortController().signal;
    expect(await getImageTaskConfig(signal)).toEqual(snapshot);
    const body = { revision: snapshot.revision, provider: 'declared', model: 'image-model', contract: { sizes: ['1536x864', '4096x4096'], qualities: ['low', 'high'] as ('low' | 'high')[], maxReferences: 8 } };
    await saveImageTaskContract({ ...body, ...{ apiKey: 'not-forwarded', isActive: true, imageToImage: true } }, signal);
    expect(JSON.parse(calls[1].data)).toEqual(body);
    expect(calls.map(c => [c.method, c.url, c.signal])).toEqual([['get', endpoint, signal], ['put', endpoint, signal]]);
  });
  it('keeps a visible entry but does not read configuration while administrators use other provider editors', async () => {
    render(<ImageTaskContractEditor deferRead />);
    expect(screen.getByRole('heading', { name: '图片任务参数契约' })).toBeInTheDocument();
    await act(async () => {});
    expect(calls).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '打开图片任务契约' }));
    await waitFor(() => expect(save()).toBeEnabled());
    expect(calls.map(config => [config.method, config.url])).toEqual([['get', endpoint]]);
  });
  it('offers explicit unsaved defaults and explains missing Key/activation and declaration vs verification', async () => {
    await mount();
    expect(screen.getByLabelText('1024 × 1024（1:1）')).toBeChecked();
    expect(screen.getByLabelText('medium')).toBeChecked();
    expect(screen.getByLabelText('最多参考图数量')).toHaveValue(1);
    expect(screen.getByText(/人工声明.*不是实测能力/)).toBeInTheDocument();
    expect(screen.getByText(/供应商状态：.*未配置 Key/)).toBeInTheDocument();
    expect(screen.getByText(/供应商状态：.*未启用/)).toBeInTheDocument();
    expect(screen.getByText(/尚未保存契约/)).toBeInTheDocument();
    expect(calls.filter(c => c.method === 'put')).toHaveLength(0);
    fireEvent.click(save());
    await screen.findByText(/契约已保存/);
    expect(JSON.parse(calls.find(c => c.method === 'put')!.data)).toEqual({ revision: 'revision-one', provider: 'declared', model: 'image-model', contract: { sizes: ['1024x1024'], qualities: ['medium'], maxReferences: 1 } });
    expect(screen.getByText(/供应商状态：.*未配置 Key/)).toBeInTheDocument();
  });
  it('documents the multipart image-data-only contract and honest fidelity limits', async () => {
    await mount();
    expect(screen.getByText(/多参考图 Multipart/)).toBeInTheDocument();
    expect(screen.getByText(/Base64 PNG.*私有/)).toBeInTheDocument();
    expect(screen.getByText(/URL-only.*不会自动跟随/)).toBeInTheDocument();
    expect(screen.getByText(/未实测.*不保证绝对保真/)).toBeInTheDocument();
    expect(calls.filter(config => config.method !== 'get')).toHaveLength(0);
  });
  it('preserves exact actual pixel sizes and low/medium/high values with bounds 1..8', async () => {
    await mount();
    fireEvent.click(screen.getByLabelText('1024 × 1024（1:1）'));
    expect(save()).toBeDisabled();
    fireEvent.click(screen.getByLabelText('1536 × 864（16:9）'));
    fireEvent.click(screen.getByLabelText('4096 × 4096（1:1）'));
    fireEvent.click(screen.getByLabelText('medium')); expect(save()).toBeDisabled();
    fireEvent.click(screen.getByLabelText('low')); fireEvent.click(screen.getByLabelText('high'));
    fireEvent.change(screen.getByLabelText('最多参考图数量'), { target: { value: '9' } }); expect(save()).toBeDisabled();
    fireEvent.change(screen.getByLabelText('最多参考图数量'), { target: { value: '8' } }); fireEvent.click(save());
    await screen.findByText(/契约已保存/);
    const body = JSON.parse(calls.find(c => c.method === 'put')!.data);
    expect(body.contract.sizes.sort()).toEqual(['1536x864', '4096x4096']);
    expect(body.contract.qualities).toEqual(['low', 'high']);
    expect(body.contract.maxReferences).toBe(8);
  });
  it('requires explicit image input capability regardless of model name and only OpenAI Images edits protocol', async () => {
    await mount();
    fireEvent.change(screen.getByLabelText('契约模型'), { target: { value: 'gpt-image-name-is-not-capability' } });
    expect(save()).toBeDisabled();
    expect(screen.getByText(/必须先.*imageToImage/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('契约供应商'), { target: { value: 'unsupported' } });
    expect(save()).toBeDisabled();
    expect(screen.getByText(/仅支持明确的 OpenAI Images edits/)).toBeInTheDocument();
    expect(calls.filter(c => c.method === 'put')).toHaveLength(0);
  });
  it('retains the known draft on failed refresh and exits loading; recovery requires an explicit read', async () => {
    await mount(); status = 503;
    fireEvent.click(screen.getByRole('button', { name: '重新读取契约' }));
    await screen.findByText(/已知契约已过期/);
    expect(screen.getByLabelText('1024 × 1024（1:1）')).toBeChecked();
    expect(save()).toBeDisabled();
    expect(screen.getByRole('button', { name: '重新读取契约' })).toBeEnabled();
    status = 200; fireEvent.click(screen.getByRole('button', { name: '重新读取契约' }));
    await waitFor(() => expect(save()).toBeEnabled());
  });
  it('keeps a conflicting draft and confirms discard before re-reading', async () => {
    await mount();
    fireEvent.change(screen.getByLabelText('最多参考图数量'), { target: { value: '4' } });
    status = 409; fireEvent.click(save());
    await screen.findByText(/版本冲突/);
    expect(screen.getByLabelText('最多参考图数量')).toHaveValue(4);
    expect(save()).toBeDisabled();
    status = 200; fireEvent.click(screen.getByRole('button', { name: '重新读取契约' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '放弃契约修改并继续' }));
    await waitFor(() => expect(screen.getByLabelText('最多参考图数量')).toHaveValue(1));
  });
  it('registers its own dirty source without clearing another editor', async () => {
    function Harness() {
      const registry = useCreationDirtyRegistry();
      return <CreationDirtyContext.Provider value={{ ...registry.registry, blocked: false }}><span data-testid="dirty">{String(registry.dirtyValue)}</span><button onClick={() => registry.reportDirty(true)}>其他编辑器修改</button><button onClick={() => registry.reportDirty(false)}>其他编辑器保存</button><ImageTaskContractEditor /></CreationDirtyContext.Provider>;
    }
    render(<Harness />); await waitFor(() => expect(save()).toBeEnabled());
    fireEvent.change(screen.getByLabelText('最多参考图数量'), { target: { value: '3' } });
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    fireEvent.click(screen.getByRole('button', { name: '其他编辑器修改' }));
    fireEvent.click(save()); await screen.findByText(/契约已保存/);
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    fireEvent.click(screen.getByRole('button', { name: '其他编辑器保存' }));
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
  });
  it('drops old administrator responses on logout/login ABA and user role transitions', async () => {
    let resolve!: (value: ImageTaskConfig) => void;
    getReply = () => new Promise(done => { resolve = done; });
    render(<ImageTaskContractEditor />);
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => useAdminStore.setState({ token: null }));
    expect(screen.queryByLabelText('契约供应商')).not.toBeInTheDocument();
    getReply = null;
    act(() => useAdminStore.setState({ token: 'isolated-admin' }));
    await waitFor(() => expect(save()).toBeEnabled());
    await act(async () => { resolve({ ...configuration(), providers: [{ ...configuration().providers[0], label: '过期管理员响应' }] }); });
    expect(screen.queryByText('过期管理员响应')).not.toBeInTheDocument();
    act(() => { useUserStore.setState({ roles: ['operator'] }); useAdminStore.setState({ token: null }); });
    expect(screen.queryByLabelText('契约供应商')).not.toBeInTheDocument();
  });
});
