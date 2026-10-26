import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ upload: vi.fn(), ensure: vi.fn(), assert: vi.fn(), create: vi.fn(), open: vi.fn(), update: vi.fn() }));
vi.mock('../src/services/personalAssets', () => ({ ensurePersonalAssets: mocks.ensure }));
vi.mock('../src/infinite-canvas/services/image-storage', () => ({ uploadImage: mocks.upload }));
vi.mock('../src/infinite-canvas/lib/canvas-account', () => ({ assertCanvasAccount: mocks.assert }));
vi.mock('../src/infinite-canvas/stores/canvas/use-canvas-store', () => ({ useCanvasStore: { getState: () => ({ createProject: mocks.create, openProject: mocks.open, updateProject: mocks.update }) } }));
import { exportMaskEditToCanvas } from '../src/services/maskEditCanvas';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.ensure.mockResolvedValue({ owner: 'owner', revision: 1 });
  mocks.create.mockReturnValue('new-canvas');
  mocks.open.mockReturnValue({ nodes: [], connections: [] });
  mocks.upload.mockImplementation(async (value: string) => ({ url: 'blob:' + value, storageKey: 'image:' + value, width: 512, height: 512, mimeType: 'image/png' }));
});
describe('guided mask canvas exports', () => {
  it('exports the original, overlay and draft result with a persistent native mask', async () => {
    await expect(exportMaskEditToCanvas('original', 'overlay', 'transparent-mask', '修改选区', { newTitle: '局部改图' })).resolves.toBe('new-canvas');
    const patch = mocks.update.mock.calls[0][1];
    expect(patch.nodes).toHaveLength(3);
    expect(patch.connections).toHaveLength(2);
    const result = patch.nodes[2];
    expect(result.metadata.maskEdit).toEqual({ mode: 'guided', source: { storageKey: 'image:original', url: 'blob:original' }, mask: { storageKey: 'image:transparent-mask', url: 'blob:transparent-mask' } });
    expect(result.metadata.references).toContain('image:transparent-mask');
    expect(result.metadata.prompt).toContain('修改选区');
  });
  it('does not change another account canvas if the account changed while loading images', async () => {
    mocks.assert.mockImplementation(() => { throw new Error('account changed'); });
    await expect(exportMaskEditToCanvas('original', 'overlay', 'mask', '改图', { projectId: 'existing' })).rejects.toThrow('account changed');
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
