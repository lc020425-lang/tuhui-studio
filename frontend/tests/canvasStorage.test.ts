import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import localforage from 'localforage';

const disk = vi.hoisted(() => new Map<string, unknown>());
vi.mock('localforage', () => {
  const instance = (prefix = '') => ({
    getItem: vi.fn(async (key: string) => disk.get(prefix + key) ?? null),
    setItem: vi.fn(async (key: string, value: unknown) => { disk.set(prefix + key, value); return value; }),
    removeItem: vi.fn(async (key: string) => { disk.delete(prefix + key); }),
    iterate: vi.fn(async (iterator: (value: unknown, key: string, index: number) => unknown) => {
      for (const [key, value] of disk) if (key.startsWith(prefix)) iterator(value, key.slice(prefix.length), 0);
    }),
  });
  return { default: { config: vi.fn(), ...instance(), createInstance: ({ storeName }: { storeName: string }) => instance(`${storeName}/`) } };
});
vi.mock('@ic/lib/image-thumbnail', () => ({ createImageThumbnail: async () => undefined }));

import { createAccountFileStore, localForageStorage, retryCanvasWrites, useCanvasSaveState } from '../src/infinite-canvas/lib/localforage-storage';
import { canvasAccountKey, hydrateCanvasAccount, selectCanvasAccount } from '../src/infinite-canvas/lib/canvas-account';
import { useCanvasStore } from '../src/infinite-canvas/stores/canvas/use-canvas-store';
import { useConfigStore } from '../src/infinite-canvas/stores/use-config-store';
import { useAgentStore } from '../src/infinite-canvas/stores/use-agent-store';
import { setImageBlob, resolveImageUrl, getImageBlob } from '../src/infinite-canvas/services/image-storage';
import { setMediaBlob, resolveMediaUrl, getMediaBlob } from '../src/infinite-canvas/services/file-storage';
import { useAssetStore } from '../src/infinite-canvas/stores/use-asset-store';
import { ensurePersonalAssets, savePersonalAsset } from '../src/services/personalAssets';

const tick = async () => { for (let i = 0; i < 15; i += 1) await Promise.resolve(); };
async function login(owner: string) { selectCanvasAccount(`token-${owner}`, owner); await hydrateCanvasAccount(); }

describe('actual canvas storage boundary', () => {
  beforeEach(async () => {
    vi.stubGlobal('URL', class extends URL { static createObjectURL = vi.fn(() => `blob:${Math.random()}`); static revokeObjectURL = vi.fn(); });
    selectCanvasAccount(null, null); await tick(); disk.clear(); localStorage.clear();
  });
  afterEach(() => { selectCanvasAccount(null, null); vi.unstubAllGlobals(); });

  it('does not expose ownerless legacy projects to a logged-out visitor', async () => {
    disk.set('infinite-canvas:canvas_store', 'private legacy project');
    expect(await localForageStorage.getItem('infinite-canvas:canvas_store')).toBeNull();
    expect(disk.get('infinite-canvas:canvas_store')).toBe('private legacy project');
  });

  it('does not allow a logged-out visitor to overwrite legacy credentials', async () => {
    disk.set('infinite-canvas:ai_config_store', 'legacy credentials');
    await localForageStorage.setItem('infinite-canvas:ai_config_store', 'guest');
    expect(disk.get('infinite-canvas:ai_config_store')).toBe('legacy credentials');
  });

  it('isolates real projects, model credentials, Agent credentials and files across A/B/A', async () => {
    const files = createAccountFileStore('media_files');
    await login('A');
    useCanvasStore.getState().createProject('A private');
    useConfigStore.getState().updateConfig('apiKey', 'secret-A');
    useAgentStore.getState().setAgentState({ token: 'agent-secret-A' });
    useAgentStore.getState().connectAgent();
    useAssetStore.getState().addAsset({ kind: 'text', title: 'asset-A', tags: [], coverUrl: '', data: { content: 'A secret' } });
    await files.setItem('video:same-key', new Blob(['A']));
    await tick();
    await login('B');
    expect(useCanvasStore.getState().projects).toEqual([]);
    expect(useConfigStore.getState().config.apiKey).toBe('');
    expect(useAgentStore.getState().token).toBe('');
    expect(useAssetStore.getState().assets).toEqual([]);
    expect(await files.getItem('video:same-key')).toBeNull();
    useCanvasStore.getState().createProject('B private');
    await tick();
    await login('A');
    expect(useCanvasStore.getState().projects.map(project => project.title)).toEqual(['A private']);
    expect(useConfigStore.getState().config.apiKey).toBe('secret-A');
    expect(useAgentStore.getState().token).toBe('agent-secret-A');
    expect(useAgentStore.getState().enabled).toBe(false);
    expect(useAssetStore.getState().assets[0].title).toBe('asset-A');
    expect(await files.getItem('video:same-key')).toBeInstanceOf(Blob);
  });

  it('rejects late owner A reads instead of hydrating B', async () => {
    await login('A');
    let resolve!: (value: string) => void;
    vi.mocked(localforage.getItem).mockImplementationOnce(() => new Promise<string>(done => { resolve = done; }) as never);
    const read = Promise.resolve(localForageStorage.getItem('slow'));
    const rejected = expect(read).rejects.toMatchObject({ name: 'AbortError' });
    await login('B');
    resolve('A secret');
    await rejected;
  });

  it('allows deliberate personal assets from any module, persists them and keeps owners isolated', async () => {
    await login('A');
    await ensurePersonalAssets();
    for (const source of ['产品工具', '公共画廊', 'Canvas', '自定义来源']) {
      await savePersonalAsset({ kind: 'text', title: source, content: `saved from ${source}`, source });
    }
    expect(useAssetStore.getState().assets).toHaveLength(4);
    await login('B');
    expect(useAssetStore.getState().assets).toEqual([]);
    await login('A');
    expect(useAssetStore.getState().assets.map(asset => asset.source)).toEqual(['自定义来源', 'Canvas', '公共画廊', '产品工具']);
    selectCanvasAccount(null, null);
    await expect(savePersonalAsset({ kind: 'text', title: 'private', content: 'no guest writes', source: 'any' })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not report a custom asset as saved when its durable write fails', async () => {
    await login('A');
    vi.mocked(localforage.setItem).mockRejectedValueOnce(new Error('asset disk failed'));
    await expect(savePersonalAsset({ kind: 'text', title: 'draft', content: 'private notes', source: 'manual' })).rejects.toThrow('asset disk failed');
    retryCanvasWrites();
    await tick();
    expect(useCanvasSaveState.getState().status).toBe('saved');
    await login('B');
    await login('A');
    expect(useAssetStore.getState().assets[0].title).toBe('draft');
  });

  it('does not merge a late persisted A project into B or into logged-out runtime', async () => {
    let resolve!: (value: string) => void;
    vi.mocked(localforage.getItem).mockImplementationOnce(() => new Promise<string>(done => { resolve = done; }) as never);
    selectCanvasAccount('late-A', 'A');
    await tick();
    await login('B');
    resolve(JSON.stringify({ state: { projects: [{ id: 'A-private' }], deletedProjects: [] }, version: 0 }));
    await tick();
    expect(useCanvasStore.getState().projects).toEqual([]);
    selectCanvasAccount(null, null);
    expect(useCanvasStore.getState()).toMatchObject({ hydrated: false, projects: [] });
  });

  it('rejects project reads and writes without the active account scope', async () => {
    expect(() => useCanvasStore.getState().createProject('unowned')).toThrow(/账号/);
    await login('A');
    const id = useCanvasStore.getState().createProject('owned');
    selectCanvasAccount(null, null);
    expect(() => useCanvasStore.getState().openProject(id)).toThrow(/账号/);
    expect(() => useCanvasStore.getState().renameProject(id, 'late edit')).toThrow(/账号/);
    expect(() => useCanvasStore.getState().deleteProjects([id])).toThrow(/账号/);
    expect(useCanvasStore.getState().projects).toEqual([]);
  });

  it('keeps a failed project save visible when unrelated configuration saves succeed', async () => {
    await login('A');
    vi.mocked(localforage.setItem).mockRejectedValueOnce(new Error('project disk failed'));
    useCanvasStore.getState().createProject('unsaved');
    await tick();
    useConfigStore.getState().updateConfig('size', '16:9');
    await tick();
    expect(useCanvasSaveState.getState()).toMatchObject({ status: 'error', error: expect.stringContaining('project disk failed') });
    retryCanvasWrites();
    await tick();
    expect(useCanvasSaveState.getState().status).toBe('saved');
  });

  it('drains a newer snapshot even when the older in-flight transaction fails', async () => {
    await login('A');
    let fail!: (error: Error) => void;
    vi.mocked(localforage.setItem).mockImplementationOnce(() => new Promise((_done, reject) => { fail = reject; }));
    const id = useCanvasStore.getState().createProject('older');
    useCanvasStore.getState().renameProject(id, 'latest');
    fail(new Error('old transaction failed'));
    await tick();
    const key = canvasAccountKey('infinite-canvas:canvas_store')!;
    expect(String(disk.get(key))).toContain('latest');
    expect(useCanvasSaveState.getState().status).toBe('saved');
  });

  it('journals synchronously before pagehide and recovers without an awaited unload', async () => {
    await login('A');
    const key = canvasAccountKey('infinite-canvas:canvas_store')!;
    vi.mocked(localforage.setItem).mockRejectedValueOnce(new Error('disk unavailable'));
    const id = useCanvasStore.getState().createProject('last edit');
    window.dispatchEvent(new Event('pagehide'));
    expect(JSON.parse(localStorage.getItem(`${key}:journal`)!).state.projects[0].id).toBe(id);
    await tick();
    expect(useCanvasSaveState.getState().status).toBe('error');
    selectCanvasAccount(null, null);
    await login('A');
    expect(useCanvasStore.getState().projects[0].id).toBe(id);
    await tick();
    expect(useCanvasSaveState.getState().status).toBe('saved');
  });

  it('reports quota errors and retries pending writes', async () => {
    await login('A');
    vi.mocked(localforage.setItem).mockRejectedValueOnce(new DOMException('quota', 'QuotaExceededError'));
    useCanvasStore.getState().createProject('quota');
    await tick();
    expect(useCanvasSaveState.getState()).toMatchObject({ status: 'error', error: expect.stringContaining('QuotaExceededError') });
    retryCanvasWrites();
    await tick();
    expect(useCanvasSaveState.getState().status).toBe('saved');
  });

  it('does not flush an in-flight A write into the new account B', async () => {
    await login('A');
    const keyA = canvasAccountKey('infinite-canvas:canvas_store')!;
    let finish!: () => void;
    vi.mocked(localforage.setItem).mockImplementationOnce((key, value) => new Promise(done => {
      finish = () => { disk.set(key, value); done(value); };
    }));
    useCanvasStore.getState().createProject('A pending');
    await login('B');
    useCanvasStore.getState().createProject('B only');
    finish();
    await tick();
    const keyB = canvasAccountKey('infinite-canvas:canvas_store')!;
    expect(String(disk.get(keyB))).not.toContain('A pending');
    expect(String(disk.get(keyA))).toContain('A pending');
    expect(useCanvasStore.getState().projects.map(project => project.title)).toEqual(['B only']);
  });

  it('isolates actual image/media blobs and revokes cached object URLs on account switches', async () => {
    await login('A');
    const image = await setImageBlob('image:shared-id', new Blob(['private image'], { type: 'image/png' }));
    const video = await setMediaBlob('video:shared-id', new Blob(['private video'], { type: 'video/mp4' }));
    expect(await resolveImageUrl('image:shared-id')).toBe(image);
    await login('B');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(image);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(video);
    expect(await resolveImageUrl('image:shared-id')).toBe('');
    expect(await resolveMediaUrl('video:shared-id')).toBe('');
    expect(await getImageBlob('image:shared-id')).toBeNull();
    expect(await getMediaBlob('video:shared-id')).toBeNull();
    await login('A');
    expect(await getImageBlob('image:shared-id')).toBeInstanceOf(Blob);
    expect(await getMediaBlob('video:shared-id')).toBeInstanceOf(Blob);
  });

  it('surfaces a synchronous journal quota error while the durable write is still pending', async () => {
    await login('A');
    let finish!: () => void;
    vi.mocked(localforage.setItem).mockImplementationOnce((_key, value) => new Promise(done => { finish = () => done(value); }));
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new DOMException('quota', 'QuotaExceededError'); });
    useCanvasStore.getState().createProject('not durable yet');
    expect(useCanvasSaveState.getState()).toMatchObject({ status: 'error', error: expect.stringContaining('QuotaExceededError') });
    finish();
    await tick();
    expect(useCanvasSaveState.getState().status).toBe('saved');
  });
});
