import type * as ActualApi from '../src/api';
import type * as PrivateMedia from '../src/modules/workspace/privateMedia';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGenerateStore, useUserStore } from '../src/store';
import toast from 'react-hot-toast';
const api = vi.hoisted(() => ({ providers: vi.fn(), config: vi.fn(), skills: vi.fn(), generate: vi.fn(), status: vi.fn(), profile: vi.fn(), lookup: vi.fn(), restore: vi.fn(), upload: vi.fn(), recognize: vi.fn(), promptOptions: vi.fn() }));
vi.mock('../src/modules/workspace/privateMedia', async original => ({
  ...await original<typeof PrivateMedia>(), getWorkspaceReference: api.restore,
}));
vi.mock('../src/api', async original => ({ ...await original<typeof ActualApi>(), getImageModelProviders: api.providers, getPublicSiteConfig: api.config, getAgentSkills: api.skills, generate: api.generate, getGenerateStatus: api.status, getCurrentUser: api.profile, getGenerationByIdempotencyKey: api.lookup, uploadWorkspaceReference:api.upload, understandProductRequest:api.recognize, getPromptOptions: api.promptOptions }));
vi.mock('react-hot-toast', () => ({ default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));
import { ProductImagePage as WorkspacePage } from '../src/pages/ProductImagePage';
import { productCreationPrompt } from '../src/services/productCreation';
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useUserStore.getState().setAuth('product-token', 'product-user');
  useUserStore.getState().applyProfile('product-token', { id: 'product-user', username: 'product-user', permissions, quota: { used: 4, limit: 50, remaining: 46 } });
  useGenerateStore.getState().createTask('商品测试');
  useGenerateStore.getState().setParams({ prompt: '保留磨砂质感', productName: '', creationMode: 'hero', provider: 'mock', model: 'test-model', count: 1, aspectRatio: '1:1', customAspectRatio: undefined });
  api.lookup.mockResolvedValue({ id: 'recovered-image' });
  api.providers.mockResolvedValue([{ provider: 'mock', label: '测试模型', models: ['test-model'], aspectRatios: { 'test-model': ['1:1', '16:9'] } }]);
  api.config.mockResolvedValue({}); api.skills.mockResolvedValue([]);
  api.promptOptions.mockResolvedValue({ scenes: {}, categories: {}, styles: {}, productUnderstanding: { enabled: false, available: false } });
  api.generate.mockResolvedValue({ id: 'new-image', pending: true });
  api.status.mockResolvedValue({ id: 'new-image', status: 'completed', imageUrl: '/uploads/new.png' });
  api.profile.mockResolvedValue({ id: 'product-user', username: 'product-user', permissions, quota: { used: 5, limit: 50, remaining: 45 } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); useUserStore.getState().logout(); });
async function ready() { render(<WorkspacePage />); await waitFor(() => expect(screen.getByRole('button', { name: '生成图片' })).toBeEnabled()); }

describe('product creation workspace', () => {
  it('opts into a master without changing the format or the normal download', async () => {
    useGenerateStore.getState().setParams({ outputFormat: 'webp', keepMaster: false });
    await ready();
    const toggle = screen.getByRole('checkbox', { name: '保留高清原图' });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(api.generate.mock.calls[0][0]).toMatchObject({ keepMaster: true, outputFormat: 'webp' });
    cleanup();
    api.status.mockResolvedValue({ id: 'new-image', status: 'completed', imageUrl: '/uploads/product.webp',
      masterAvailable: true, originalWidth: 1254, originalHeight: 1254, width: 1024, height: 1024 });
    render(<WorkspacePage />);
    expect(await screen.findByRole('button', { name: /下载高清原图.*1254×1254/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '下载第 1 张图片' })).toBeInTheDocument();
  });

  it('直接显示输出格式且忽略历史背景与固定种子', async () => {
    useGenerateStore.getState().setParams({ outputFormat: 'jpeg', outputCompression: 72 });
    await ready();
    expect(screen.getByRole('combobox', { name: '输出格式' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '高级参数' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: '背景' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('种子')).not.toBeInTheDocument();
    const saved = { ...useGenerateStore.getState().params, outputBackground: 'transparent', outputSeedRandom: false, outputSeed: 42 };
    act(() => { useGenerateStore.setState({ params: saved }); });
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(api.generate.mock.calls[0][0]).toMatchObject({ outputFormat: 'jpeg', outputCompression: 72 });
    expect(api.generate.mock.calls[0][0]).not.toHaveProperty('background');
    expect(api.generate.mock.calls[0][0]).not.toHaveProperty('seed');
  });

  it.each([[47, 3, '今日剩余 3 张'], [1, 49, '今日剩余 46 张'], [50, 0, '全站今日额度已用完']])('shows usable quota when site usage is %s', async (used, remaining, label) => {
    useUserStore.setState({ quota: { used: 4, limit: 50, remaining: 46, site: { used: Number(used), limit: 50, remaining: Number(remaining) } } });
    await ready();
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it('hides the AI requirement toggle when the admin has not enabled it', async () => {
    await ready();
    expect(screen.queryByLabelText('开启 AI 需求识别')).not.toBeInTheDocument();
  });

  it('shows the AI requirement toggle once the admin enables it and the multimodal channel is ready', async () => {
    api.promptOptions.mockResolvedValue({ scenes: {}, categories: {}, styles: {}, productUnderstanding: { enabled: true, available: true } });
    await ready();
    await waitFor(() => expect(screen.getByLabelText('开启 AI 需求识别')).toBeInTheDocument());
  });

  it('asks for a product image before running requirement recognition', async () => {
    api.promptOptions.mockResolvedValue({ scenes: {}, categories: {}, styles: {}, productUnderstanding: { enabled: true, available: true } });
    await ready();
    fireEvent.click(await screen.findByLabelText('开启 AI 需求识别'));
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('AI 需求识别需要先上传商品图'));
    expect(api.generate).not.toHaveBeenCalled();
  });

  it('removes purpose and SKU controls and ignores their saved values when generating', async () => {
    useGenerateStore.getState().setParams({ productName: '旧商品 A102', creationMode: 'hero' });
    await ready();
    expect(screen.queryByRole('group', { name: '出图用途' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /商品名称|SKU/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(api.generate.mock.calls[0][0].prompt).toBe('保留磨砂质感');
    expect(screen.getByRole('textbox', { name: '绘图提示词' })).toHaveValue('保留磨砂质感');
    expect(useGenerateStore.getState().params).toMatchObject({ productName: '', creationMode: 'free' });
  });
  it('keeps the previous batch when generating again, and restores it from the batch sidebar', async () => {
    const previous = useGenerateStore.getState().activeTaskId;
    useGenerateStore.getState().setTaskResults(previous, [{ id: 'old-image', status: 'completed', imageUrl: '/uploads/old.png' }]);
    useGenerateStore.getState().setTaskStatus(previous, 'completed');
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    const next = useGenerateStore.getState().activeTaskId;
    expect(next).not.toBe(previous);
    expect(useGenerateStore.getState().tasks.find(item => item.id === previous)?.results[0].id).toBe('old-image');
    const sidebar = screen.getByRole('complementary', { name: '生成批次列表' });
    fireEvent.click(within(sidebar).getByRole('button', { name: /^保留磨砂质感\s*已完成 1\/1 张/ }));
    expect(useGenerateStore.getState().activeTaskId).toBe(previous);
  });
  it('keeps historical metadata while new batches use the editable prompt', async () => {
    const previous = useGenerateStore.getState().activeTaskId;
    useGenerateStore.getState().setParams({ productName: '旧商品 B22', creationMode: 'scene' });
    useGenerateStore.getState().setTaskResults(previous, [{ id: 'old-image', status: 'completed', imageUrl: '/uploads/old.png' }]);
    useGenerateStore.getState().setTaskStatus(previous, 'completed');
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    const state = useGenerateStore.getState();
    expect(state.activeTaskId).not.toBe(previous);
    expect(state.tasks.find(task => task.id === previous)?.params.productName).toBe('旧商品 B22');
    expect(state.params).toMatchObject({ productName: '', creationMode: 'free' });
    expect(api.generate.mock.calls[0][0].prompt).toBe('保留磨砂质感');
  });
  it('preserves the original prompt in free creation mode', () => {
    expect(productCreationPrompt('原始提示词', 'free')).toBe('原始提示词');
  });
});

it('re-recognition cannot submit a paid request; all batch slots share staged asset ids',async()=>{
  api.promptOptions.mockResolvedValue({productUnderstanding:{enabled:true,available:true}});
  api.providers.mockResolvedValue([{provider:'mock',models:['test-model'],capabilities:{'test-model':{imageToImage:true,textToImage:true}}}]);
  api.recognize.mockResolvedValue({prompt:'optimized',negativePrompt:'',understanding:{productName:'cup',category:'',materials:[],colors:[],sellingPoints:[],mustKeep:[],targetAudience:'',scene:''}});
  api.upload.mockResolvedValue({id:'asset'});
  useGenerateStore.getState().setParams({sourceImage:'data:image/png;base64,AA==',count:2});useGenerateStore.getState().setMode('img2img');
  await ready();fireEvent.click(await screen.findByLabelText('开启 AI 需求识别'));fireEvent.click(screen.getByRole('button',{name:'生成图片'}));
  fireEvent.click(await screen.findByText('重新识别'));await waitFor(()=>expect(api.recognize).toHaveBeenCalledTimes(2));expect(api.generate).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText('按识别结果生成 2 张'));await waitFor(()=>expect(api.generate).toHaveBeenCalledTimes(2));expect(api.upload).toHaveBeenCalledTimes(1);
  for (const [payload] of api.generate.mock.calls) {expect(payload.referenceIds).toEqual(['asset']);expect(payload.sourceImage).toBeUndefined();}
});

it('uses the first image for recognition and every staged image for each generated option', async () => {
  api.promptOptions.mockResolvedValue({ productUnderstanding: { enabled: true, available: true } });
  api.providers.mockResolvedValue([{
    provider: 'mock', models: ['test-model'],
    capabilities: { 'test-model': { textToImage: true, imageToImage: true } },
  }]);
  const sources = ['AA==', 'AQ==', 'Ag=='].map(data => 'data:image/png;base64,' + data);
  api.recognize.mockResolvedValue({
    prompt: 'optimized', negativePrompt: '',
    understanding: { productName: 'cup', category: '', materials: [], colors: [], sellingPoints: [], mustKeep: [], targetAudience: '', scene: '' },
  });
  const ids = ['asset-a', 'asset-b', 'asset-c'];
  for (const id of ids) api.upload.mockResolvedValueOnce({ id });
  useGenerateStore.getState().setParams({ sourceImages: sources, count: 2 });
  useGenerateStore.getState().setMode('img2img');
  await ready();
  fireEvent.click(await screen.findByLabelText('开启 AI 需求识别'));
  fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
  const send = await screen.findByText('按识别结果生成 2 张');
  expect(api.recognize).toHaveBeenCalledWith(expect.objectContaining({ productImage: sources[0] }));
  expect(api.generate).not.toHaveBeenCalled();
  fireEvent.click(send);
  await waitFor(() => expect(api.generate).toHaveBeenCalledTimes(2));
  expect(api.upload.mock.calls.map(([image]) => image)).toEqual(sources);
  for (const [payload] of api.generate.mock.calls) expect(payload.referenceIds).toEqual(ids);
});

it('unlocks recognition when the user edits the brief and ignores the outdated response', async () => {
  api.providers.mockResolvedValue([{
    provider: 'mock', models: ['test-model'],
    capabilities: { 'test-model': { textToImage: true, imageToImage: true } },
  }]);
  useGenerateStore.getState().setParams({ sourceImages: ['data:image/png;base64,AA=='] });
  useGenerateStore.getState().setMode('img2img');
  api.promptOptions.mockResolvedValue({ productUnderstanding: { enabled: true, available: true } });
  let finish!: (value: unknown) => void;
  api.recognize.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await ready();
  fireEvent.click(await screen.findByLabelText('开启 AI 需求识别'));
  fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
  expect(screen.getByRole('button', { name: '正在识别需求' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('绘图提示词'), { target: { value: '换个背景' } });
  await act(async () => finish({ prompt: 'outdated', negativePrompt: '' }));
  expect(screen.getByRole('button', { name: '生成图片' })).toBeEnabled();
  expect(screen.queryByText('outdated')).not.toBeInTheDocument();
  expect(api.generate).not.toHaveBeenCalled();
});

it('blocks a switch to a lower reference limit without silently losing selected images', async () => {
  api.providers.mockResolvedValue([{
    provider: 'mock', maxReferenceImages: 1, models: ['test-model'],
    capabilities: { 'test-model': { textToImage: true, imageToImage: true } },
  }]);
  useGenerateStore.getState().setParams({ sourceImages: ['data:image/png;base64,AA==', 'data:image/png;base64,Ag=='] });
  useGenerateStore.getState().setMode('img2img');
  render(<WorkspacePage />);
  await screen.findByText(/当前模型最多支持 1 张参考图/);
  expect(screen.getByRole('button', { name: '生成图片' })).toBeDisabled();
  fireEvent.keyDown(screen.getByLabelText('绘图提示词'), { key: 'Enter' });
  expect(api.upload).not.toHaveBeenCalled();
  expect(api.generate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '移除参考图 1' }));
  expect(screen.getByRole('button', { name: '生成图片' })).toBeEnabled();
  expect(screen.getByAltText('参考图 1')).toHaveAttribute('src', 'data:image/png;base64,Ag==');
});

it('prevents a click or Enter from generating without a file that is still being read', async () => {
  api.providers.mockResolvedValue([{
    provider: 'mock', models: ['test-model'],
    capabilities: { 'test-model': { textToImage: true, imageToImage: true } },
  }]);
  let finish!: () => void;
  vi.stubGlobal('FileReader', class {
    onload?: (event: { target: { result: string } }) => void;
    readAsDataURL() { finish = () => this.onload?.({ target: { result: 'data:image/png;base64,AA==' } }); }
  });
  await ready();
  const input = document.querySelector('input[type=file][multiple]')!;
  fireEvent.change(input, { target: { files: [new File(['x'], 'cup.png', { type: 'image/png' })] } });
  const submit = screen.getByRole('button', { name: '生成图片' });
  expect(submit).toBeDisabled();
  fireEvent.keyDown(screen.getByLabelText('绘图提示词'), { key: 'Enter' });
  expect(api.generate).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(useGenerateStore.getState().mode).toBe('img2img');
  expect(submit).toBeEnabled();
});

it('aborts the old submission when a user removes the reference during staging', async () => {
  api.providers.mockResolvedValue([{
    provider: 'mock', models: ['test-model'],
    capabilities: { 'test-model': { textToImage: true, imageToImage: true } },
  }]);
  useGenerateStore.getState().setParams({ sourceImages: ['data:image/png;base64,AA=='] });
  useGenerateStore.getState().setMode('img2img');
  let finish!: (value: { id: string }) => void;
  api.upload.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await ready();
  fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
  await waitFor(() => expect(api.upload).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: '移除参考图 1' }));
  await act(async () => finish({ id: 'staged-before-removal' }));
  expect(api.generate).not.toHaveBeenCalled();
  expect(useGenerateStore.getState().mode).toBe('txt2img');
  expect(useGenerateStore.getState().params.sourceImages).toBeUndefined();
});

it('will not apply an unfinished draft save to a new selection or send while it is staging', async () => {
  api.providers.mockResolvedValue([{
    provider: 'mock', models: ['test-model'],
    capabilities: { 'test-model': { textToImage: true, imageToImage: true } },
  }]);
  useGenerateStore.getState().setParams({ sourceImages: ['data:image/png;base64,AA=='] });
  useGenerateStore.getState().setMode('img2img');
  let finish!: (value: { id: string }) => void;
  api.upload.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await ready();
  fireEvent.click(screen.getByRole('button', { name: '暂存参考图' }));
  await waitFor(() => expect(api.upload).toHaveBeenCalledOnce());
  expect(screen.getByRole('button', { name: '生成图片' })).toBeDisabled();
  fireEvent.keyDown(screen.getByLabelText('绘图提示词'), { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: '移除参考图 1' }));
  await act(async () => finish({ id: '10000000-0000-4000-8000-000000000001' }));
  expect(api.generate).not.toHaveBeenCalled();
  expect(useGenerateStore.getState().params.stagedReferenceIds).toBeUndefined();
  expect(screen.getByRole('button', { name: '生成图片' })).toBeEnabled();
});

it('lets users fold the composer to inspect results and reopens it for a new batch without losing the draft', async () => {
  await ready();
  expect(screen.queryByRole('button', { name: '收起输入区' })).not.toBeInTheDocument();
  const before = useGenerateStore.getState().params.prompt;
  fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
  await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
  const collapse = await screen.findByRole('button', { name: '收起输入区' });
  expect(collapse).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(collapse);
  const expand = screen.getByRole('button', { name: '展开输入区' });
  expect(expand).toHaveAttribute('aria-expanded', 'false');
  expect(useGenerateStore.getState().params.prompt).toBe(before);
  fireEvent.click(expand);
  expect(screen.getByLabelText('绘图提示词')).toHaveValue(before);
  fireEvent.click(screen.getByRole('button', { name: '收起输入区' }));
  act(() => { useGenerateStore.getState().createTask(); });
  expect(screen.queryByRole('button', { name: '展开输入区' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('绘图提示词')).toHaveValue('');
});

it.each(['save', 'generate'])('restores staged images in order after %s and never auto-submits the recovered draft', async action => {
  api.providers.mockResolvedValue([{
    provider: 'mock', models: ['test-model'],
    capabilities: { 'test-model': { textToImage: true, imageToImage: true } },
  }]);
  useGenerateStore.getState().setParams({ sourceImages: ['data:image/png;base64,AA==', 'data:image/png;base64,AQ=='] });
  useGenerateStore.getState().setMode('img2img');
  const ids = ['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002'];
  for (const id of ids) api.upload.mockResolvedValueOnce({ id });
  await ready();
  expect(api.upload).not.toHaveBeenCalled();
  const saveOnly = action === 'save';
  fireEvent.click(screen.getByRole('button', { name: saveOnly ? '暂存参考图' : '生成图片' }));
  await waitFor(() => expect(useGenerateStore.getState().params.stagedReferenceIds).toEqual(ids));
  expect(api.generate).toHaveBeenCalledTimes(saveOnly ? 0 : 1);
  cleanup();
  const current = useGenerateStore.getState();
  const options = useGenerateStore.persist.getOptions();
  const persisted = options.partialize!(current);
  expect(JSON.stringify(persisted)).not.toContain('base64');
  useGenerateStore.setState(options.merge!(persisted, current));
  api.restore.mockImplementation(async id => new Blob([new Uint8Array([ids.indexOf(id)])], { type: 'image/png' }));
  render(<WorkspacePage />);
  const restore = await screen.findByRole('button', { name: '恢复参考图' });
  expect(api.restore).not.toHaveBeenCalled();
  fireEvent.click(restore);
  await waitFor(() => expect(useGenerateStore.getState().mode).toBe('img2img'));
  expect(useGenerateStore.getState().params.sourceImages).toEqual(['data:image/png;base64,AA==', 'data:image/png;base64,AQ==']);
  expect(api.generate).toHaveBeenCalledTimes(saveOnly ? 0 : 1);
  expect(api.upload).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('button', { name: '恢复参考图' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '移除参考图 1' }));
  expect(JSON.stringify(options.partialize!(useGenerateStore.getState()))).not.toContain(ids[0]);
});

it('requires a choice after reference bytes were stripped, including on keyboard submission', async () => {
  const state = useGenerateStore.getState();
  const options = useGenerateStore.persist.getOptions();
  state.setParams({ sourceImages: ['data:image/png;base64,AA==', 'data:image/png;base64,AQ=='] });
  state.setMode('img2img');
  const current = useGenerateStore.getState();
  const persisted = options.partialize!(current);
  expect(JSON.stringify(persisted)).not.toContain('base64');
  useGenerateStore.setState(options.merge!(persisted, current));
  render(<WorkspacePage />);
  await screen.findByText(/原有 2 张参考图未保留/);
  const send = screen.getByRole('button', { name: '生成图片' });
  expect(send).toBeDisabled();
  fireEvent.keyDown(screen.getByLabelText('绘图提示词'), { key: 'Enter' });
  expect(api.generate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '改用文生图' }));
  await waitFor(() => expect(send).toBeEnabled());
  expect(screen.queryByText(/原有 2 张参考图未保留/)).not.toBeInTheDocument();
  fireEvent.click(send);
  await waitFor(() => expect(api.generate).toHaveBeenCalledTimes(1));
  expect(api.generate.mock.calls[0][0].referenceIds).toBeUndefined();
});

describe('reference image model capability gate', () => {
  it('keeps generation unavailable when all three custom models are text-only', async () => {
    const models = ['grok-a', 'grok-b', 'grok-c'];
    api.providers.mockResolvedValue([{ provider: 'custom-test-images', label: 'test', models, capabilities: Object.fromEntries(models.map(model => [model, { textToImage: true, imageToImage: false, strength: false, maskEditing: false }])) }]);
    useGenerateStore.getState().setParams({ sourceImage: 'data:image/png;base64,c291cmNl', sourceImages: undefined });
    useGenerateStore.getState().setMode('img2img');
    render(<WorkspacePage />);
    expect(await screen.findByRole('option', { name: '暂无可用模型' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '生成图片' })).toBeDisabled();
    expect(screen.getByAltText('参考图 1')).toBeInTheDocument();
    expect(api.generate).not.toHaveBeenCalled();
  });
});

describe('workspace submission recovery', () => {
  it('keeps the current batch when a selected Skill requires a missing reference', async () => {
    const oldId = useGenerateStore.getState().activeTaskId;
    useGenerateStore.getState().setTaskResults(oldId, [{ id: 'old', imageUrl: '/old.png', status: 'completed' }]);
    const before = useGenerateStore.getState().tasks.length;
    api.skills.mockResolvedValue([{ id: 'needs-ref', name: '参考图规则', requiresReference: true, promptSuffix: '', defaultConfig: {} }]);
    await ready(); fireEvent.change(screen.getByRole('combobox', { name: '创作 Skill' }), { target: { value: 'needs-ref' } });
    fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('需要先上传参考图')));
    expect(useGenerateStore.getState().activeTaskId).toBe(oldId); expect(useGenerateStore.getState().tasks).toHaveLength(before);
    expect(api.generate).not.toHaveBeenCalled();
  });
  it('keeps the current batch when reference upload fails', async () => {
    const oldId = useGenerateStore.getState().activeTaskId;
    useGenerateStore.getState().setTaskResults(oldId, [{ id: 'old', imageUrl: '/old.png', status: 'completed' }]);
    const before = useGenerateStore.getState().tasks.length;
    useGenerateStore.getState().setParams({ sourceImages: ['bad-one', 'bad-two'] }); useGenerateStore.getState().setMode('img2img');
    api.providers.mockResolvedValue([{ provider: 'mock', models: ['test-model'], capabilities: { 'test-model': { textToImage: true, imageToImage: true, strength: false } } }]);
    api.upload.mockRejectedValue(new Error('参考图上传失败'));
    await ready(); fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.upload).toHaveBeenCalled());
    expect(useGenerateStore.getState().activeTaskId).toBe(oldId); expect(useGenerateStore.getState().tasks).toHaveLength(before);
    expect(api.generate).not.toHaveBeenCalled();
  });
  it('shows completed siblings while an earlier status request is stalled', async () => {
    const state = useGenerateStore.getState();
    state.setTaskResults(state.activeTaskId, ['slow', 'ready'].map(id => ({ id, status: 'pending', imageUrl: '' })));
    let finish!: (value: unknown) => void;
    const slow = new Promise(resolve => { finish = resolve; });
    api.status.mockImplementation(id => id === 'slow'
      ? slow : Promise.resolve({ id, status: 'completed', imageUrl: '/uploads/ready.png' }));
    render(<WorkspacePage />);
    await waitFor(() => expect(useGenerateStore.getState().results[1].status).toBe('completed'));
    expect(useGenerateStore.getState().results[0].status).toBe('pending');
    act(() => state.updateTaskResult(state.activeTaskId, 'slow', { status: 'completed', imageUrl: '/uploads/refreshed.png' }));
    await act(async () => finish({ id: 'slow', status: 'failed', error: 'stale' }));
    expect(useGenerateStore.getState().results[0].status).toBe('completed');
    expect(api.generate).not.toHaveBeenCalled();
  });

  it('persists a key before submitting and restores an ambiguous placeholder with a read-only lookup', async () => {
    const taskId = useGenerateStore.getState().activeTaskId;
    api.generate.mockImplementation(async payload => {
      const result = useGenerateStore.getState().results[0];
      expect(result.idempotencyKey).toBe(payload.idempotencyKey);
      throw { response: { status: 400 }, message: 'fixture rejection' };
    });
    await ready(); fireEvent.click(screen.getByRole('button', { name: '生成图片' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    const savedKey = useGenerateStore.getState().results[0].idempotencyKey;
    expect(savedKey).toEqual(expect.any(String));
    cleanup();
    useGenerateStore.getState().setTaskResults(taskId, [{ id: 'pending-reload', imageUrl: '', status: 'pending', idempotencyKey: savedKey, submitting: true }]);
    const current = useGenerateStore.getState();
    const options = useGenerateStore.persist.getOptions();
    useGenerateStore.setState(options.merge!(options.partialize!(current), current));
    api.generate.mockClear(); api.status.mockResolvedValue({ id: 'recovered-image', status: 'completed', imageUrl: '/uploads/recovered.png' });
    render(<WorkspacePage />);
    await waitFor(() => expect(useGenerateStore.getState().results[0]).toMatchObject({ id: 'recovered-image', status: 'completed' }));
    expect(api.lookup).toHaveBeenCalledWith(savedKey); expect(api.generate).not.toHaveBeenCalled();
  });
});
