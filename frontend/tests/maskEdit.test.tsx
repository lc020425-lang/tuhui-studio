import type * as ActualApi from '../src/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { useUserStore } from '../src/store';
import { handOffToMaskEdit, maskEditingProviders, maskEditAspectRatio, readMaskEditHistory, takeMaskEditHandoff, writeMaskEditHistory } from '../src/services/maskEdit';
import type { CanvasImageMaskEditPayload } from '../src/components/mask/ImageMaskEditor';

const api = vi.hoisted(() => ({ providers: vi.fn(), videoProviders: vi.fn(), config: vi.fn(), generate: vi.fn(), status: vi.fn(), keep: vi.fn(), profile: vi.fn(), error: vi.fn(), normalize: vi.fn() }));
vi.mock('../src/api', async original => ({ ...await original<typeof ActualApi>(), getImageModelProviders: api.providers, getVideoModelProviders: api.videoProviders, getPublicSiteConfig: api.config, generate: api.generate, getGenerateStatus: api.status, keepGeneratedImage: api.keep, getCurrentUser: api.profile }));
vi.mock('react-hot-toast', () => ({ default: { error: api.error, success: vi.fn() } }));
vi.mock('../src/services/referenceImages', () => ({ isAcceptedReferenceType: () => true, toReferenceDataUrl: api.normalize }));
vi.mock('../src/components/mask/ImageMaskEditor', () => ({ ImageMaskEditor: ({ dataUrl, busy, generateDisabled, onConfirm, controls }: { dataUrl: string; busy: boolean; generateDisabled: boolean; onConfirm: (edit: CanvasImageMaskEditPayload) => void; controls: React.ReactNode }) => <div>
  <img src={dataUrl} alt="测试原图" />{controls}
  <button disabled={busy || generateDisabled || !dataUrl} onClick={() => onConfirm({ prompt: '把选中区域改成蓝色', maskDataUrl: 'blue-overlay', inpaintMaskDataUrl: 'data:image/png;base64,bWFzaw==', width: 800, height: 1000, generate: true })}>提交蒙版</button>
</div> }));
import { MaskEditPage } from '../src/pages/MaskEditPage';

const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
const provider = { provider: 'custom-mask-channel', label: '蒙版供应商', models: ['mask-model', 'regular-model'], capabilities: { 'mask-model': { textToImage: true, imageToImage: true, strength: false, maskEditing: true }, 'regular-model': { textToImage: true, imageToImage: true, strength: false, maskEditing: false } }, aspectRatios: { 'mask-model': ['1:1', '4:5'] as const, 'regular-model': ['1:1', '4:5'] as const } };
beforeEach(() => {
  vi.resetAllMocks(); localStorage.clear();
  useUserStore.getState().setAuth('mask-token', 'owner');
  useUserStore.getState().applyProfile('mask-token', { id: 'owner', username: 'owner', permissions });
  api.normalize.mockImplementation(async (source: string) => source);
  api.providers.mockResolvedValue([provider]);
  api.videoProviders.mockResolvedValue([]);
  api.config.mockResolvedValue({ default_provider: 'custom-mask-channel', default_model: 'mask-model' });
  api.generate.mockResolvedValue({ id: 'mask-job', imageUrl: '', pending: true });
  api.status.mockResolvedValue({ id: 'mask-job', status: 'completed', imageUrl: '/uploads/mask-result.png' });
  api.profile.mockResolvedValue({ id: 'owner', username: 'owner', permissions });
  handOffToMaskEdit('owner', { dataUrl: 'data:image/png;base64,c291cmNl', title: '原图', canvasId: 'canvas' });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); useUserStore.getState().logout(); });
const mount = () => render(<MemoryRouter initialEntries={['/mask-edit']}><MaskEditPage /></MemoryRouter>);

describe('standalone mask editing', () => {
  it('offers image-to-image models for guided local editing', () => {
    expect(maskEditingProviders([{ ...provider, aspectRatios: {} }])[0].models).toEqual(['mask-model', 'regular-model']);
    expect(maskEditAspectRatio(800, 1000, ['1:1', '4:5'])).toEqual({ customAspectRatio: '4:5' });
  });
  it('hands an image to its owner once and never to another account', () => {
    expect(takeMaskEditHandoff('someone-else')).toBeNull();
    expect(takeMaskEditHandoff('owner')).toBeNull();
    handOffToMaskEdit('owner', { dataUrl: 'image', title: '图片' });
    expect(takeMaskEditHandoff('owner')?.dataUrl).toBe('image');
    expect(takeMaskEditHandoff('owner')).toBeNull();
  });
  it('submits original pixels and the transparent mask for server-side guided compositing', async () => {
    mount();
    await waitFor(() => expect(screen.getByRole('button', { name: '提交蒙版' })).toBeEnabled());
    expect(screen.getByRole('option', { name: /regular-model/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '提交蒙版' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(api.generate.mock.calls[0][0]).toMatchObject({ sourceImage: 'data:image/png;base64,c291cmNl', mask: 'data:image/png;base64,bWFzaw==', maskMode: 'guided', customAspectRatio: '4:5', provider: 'custom-mask-channel', model: 'mask-model' });
    expect(api.generate.mock.calls[0][0]).toHaveProperty('idempotencyKey');
    expect(api.normalize).toHaveBeenCalledWith('data:image/png;base64,c291cmNl', { normalizeOrientation: true, maxEdge: 4096 });
    expect(api.generate.mock.calls[0][0]).not.toHaveProperty('aspectRatio');
    expect(await screen.findByRole('button', { name: '继续改图' })).toBeInTheDocument();
    await waitFor(() => expect(readMaskEditHistory('owner')[0]).toMatchObject({ id: 'mask-job', status: 'completed' }));
    expect(readMaskEditHistory('someone-else')).toEqual([]);
  });
  it('submits on HTTP deployments where crypto.randomUUID is unavailable', async () => {
    vi.stubGlobal('crypto', {});
    mount();
    await waitFor(() => expect(screen.getByRole('button', { name: '提交蒙版' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '提交蒙版' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(api.generate.mock.calls[0][0].idempotencyKey).toEqual(expect.any(String));
    expect(api.generate.mock.calls[0][0].idempotencyKey.length).toBeGreaterThan(0);
    await screen.findByRole('button', { name: '继续改图' });
  });
  it('restores polling of accepted jobs when the page is reopened', async () => {
    writeMaskEditHistory('owner', [{ id: 'mask-job', status: 'pending', prompt: '修改区域', sourceName: '原图', imageUrl: '', createdAt: new Date().toISOString() }]);
    mount();
    expect(await screen.findByRole('button', { name: '继续改图' })).toBeInTheDocument();
    expect(api.generate).not.toHaveBeenCalled();
  });
  it.each([404, 410])('releases the editor when a restored task is gone (%s)', async status => {
    writeMaskEditHistory('owner', [{ id: 'missing-job', status: 'pending', prompt: '修改区域', sourceName: '原图', imageUrl: '', createdAt: new Date().toISOString() }]);
    api.status.mockRejectedValue(Object.assign(new Error('Not found'), { response: { status } }));
    mount();
    await waitFor(() => expect(api.status).toHaveBeenCalledWith('missing-job'));
    await waitFor(() => expect(screen.getByRole('button', { name: '提交蒙版' })).toBeEnabled());
    expect(readMaskEditHistory('owner')[0].status).toBe('failed');
    expect(screen.getByText(/任务已失效/)).toBeInTheDocument();
    expect(screen.queryByText(/正在自动重试/)).toBeNull();
    expect(api.generate).not.toHaveBeenCalled();
  });
  it('keeps an accepted task pending after a temporary status request failure', async () => {
    writeMaskEditHistory('owner', [{ id: 'mask-job', status: 'pending', prompt: '修改区域', sourceName: '原图', imageUrl: '', createdAt: new Date().toISOString() }]);
    api.status.mockRejectedValue(Object.assign(new Error('Unavailable'), { response: { status: 503 } }));
    mount();
    expect(await screen.findByText(/正在自动重试/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '提交蒙版' })).toBeDisabled();
    expect(readMaskEditHistory('owner')[0].status).toBe('pending');
    expect(api.generate).not.toHaveBeenCalled();
  });
  it('submits a regular image-to-image model using guided masking', async () => {
    mount();
    await waitFor(() => expect(screen.getByRole('button', { name: '提交蒙版' })).toBeEnabled());
    fireEvent.change(screen.getByRole('combobox', { name: '蒙版编辑模型' }), { target: { value: JSON.stringify(['custom-mask-channel', 'regular-model']) } });
    fireEvent.click(screen.getByRole('button', { name: '提交蒙版' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(api.generate.mock.calls[0][0]).toMatchObject({ model: 'regular-model', maskMode: 'guided', mask: 'data:image/png;base64,bWFzaw==' });
    await screen.findByRole('button', { name: '继续改图' });
  });
  it('does not submit when no enabled model supports image editing', async () => {
    api.providers.mockResolvedValue([{ ...provider, models: ['text-only'], capabilities: { 'text-only': { textToImage: true, imageToImage: false, strength: false } } }]);
    mount();
    expect(await screen.findByText(/请管理员启用支持图片编辑/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '提交蒙版' })).toBeDisabled();
    expect(api.generate).not.toHaveBeenCalled();
  });
});

describe('custom channel mask catalog regression', () => {
  it('uses custom image-to-image models without claiming native mask support', async () => {
    api.providers.mockResolvedValue([
      { ...provider, provider: 'custom-mask-test', label: 'test' },
      { provider: 'doubao', label: '豆包', models: ['seedream'], capabilities: { seedream: { textToImage: true, imageToImage: true, strength: false, maskEditing: false } } },
    ]);
    mount();
    await waitFor(() => expect(screen.getByRole('button', { name: '提交蒙版' })).toBeEnabled());
    expect(screen.getByRole('option', { name: /mask-model/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /regular-model/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /seedream/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '提交蒙版' }));
    await waitFor(() => expect(api.generate).toHaveBeenCalledOnce());
    expect(api.generate.mock.calls[0][0]).toMatchObject({ provider: 'custom-mask-test', model: 'mask-model', sourceImage: 'data:image/png;base64,c291cmNl', mask: 'data:image/png;base64,bWFzaw==', maskMode: 'guided' });
    await screen.findByRole('button', { name: '继续改图' });
  });
});
