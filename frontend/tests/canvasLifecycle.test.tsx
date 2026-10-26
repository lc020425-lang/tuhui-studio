import type * as ActualCanvasGenerationHelpers from '../src/infinite-canvas/lib/canvas/canvas-generation-helpers';
import type * as ActualAntd from 'antd';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import type { CanvasNodeData } from '../src/infinite-canvas/types/canvas';

const seam = vi.hoisted(() => ({ hydrate: vi.fn(), observe: vi.fn(), agentLoaded: vi.fn(), request: vi.fn(), uploaded: vi.fn() }));
vi.mock('@ic/lib/localforage-storage', () => ({
  localForageStorage: { getItem: async () => null, setItem: vi.fn(), removeItem: vi.fn() },
  createAccountFileStore: () => ({ getItem: async () => null, setItem: vi.fn(), removeItem: vi.fn(), iterate: vi.fn() }),
}));
vi.mock('@ic/lib/canvas/canvas-generation-helpers', async importOriginal => ({
  ...await importOriginal<typeof ActualCanvasGenerationHelpers>(),
  hydrateCanvasImages: seam.hydrate,
}));
vi.mock('@ic/services/api/image', () => ({ requestGeneration: seam.request, requestEdit: seam.request, requestImageQuestion: seam.request }));
vi.mock('@ic/services/image-storage', () => ({
  uploadImage: seam.uploaded, ensureImagePreview: async () => undefined, resolveImageUrl: async (_key: string, fallback: string) => fallback,
  previewUrlFor: () => undefined, subscribeImagePreviews: () => () => undefined, getImagePreviewRevision: () => 0,
  cleanupUnusedImages: vi.fn(), imageToDataUrl: vi.fn(),
}));
vi.mock('antd', async importOriginal => ({
  ...await importOriginal<typeof ActualAntd>(),
  App: { useApp: () => ({ message: { error: vi.fn(), warning: vi.fn(), success: vi.fn() }, modal: { confirm: ({ onOk }: { onOk: () => void }) => onOk() } }) },
  Modal: () => null,
}));
vi.mock('@ic/components/canvas/canvas-side-panel', () => ({ CanvasSidePanel: () => null }));
vi.mock('@ic/components/canvas/canvas-top-bar', () => ({ CanvasTopBar: (props: any) => <nav aria-label="画布工具">{props.onToggleAgent && <button onClick={props.onToggleAgent}>Agent</button>}</nav> }));
vi.mock('@ic/components/canvas/canvas-toolbar', () => ({ CanvasToolbar: (props: any) => <button onClick={props.onAddText}>添加文本</button> }));
vi.mock('@ic/components/canvas/canvas-node-hover-toolbar', () => ({ CanvasNodeHoverToolbar: () => null, CanvasNodeInfoModal: () => null }));
vi.mock('@ic/components/canvas/canvas-zoom-controls', () => ({ CanvasZoomControls: () => null }));
vi.mock('@ic/components/canvas/canvas-node', () => ({ CanvasNode: (props: any) => <div>
  <span>{props.data.title}</span><span>{props.data.metadata?.content}</span>
  <button onClick={() => props.onRetry(props.data)}>重试节点</button>
  {props.data.type === 'config' ? props.renderNodeContent(props.data) : null}
</div> }));
vi.mock('@ic/components/canvas/canvas-config-node-panel', () => ({ CanvasConfigNodePanel: (props: any) => <>
  <button onClick={() => props.onGenerate(props.node.id)}>开始生成</button>
  <button onClick={() => props.onStop(props.node.id)}>停止生成</button>
</> }));
vi.mock('@ic/components/canvas/infinite-canvas', () => ({ InfiniteCanvas: (props: any) => <div ref={props.containerRef} data-testid="surface" data-viewport={JSON.stringify(props.viewport)}>{props.children}</div> }));
vi.mock('@ic/components/agent/agent-panel', () => {
  seam.agentLoaded();
  return { AgentPanel: () => <div>实际懒加载 Agent 面板</div> };
});

import CanvasPage from '../src/infinite-canvas/pages/canvas/project';
import { useCanvasStore, type CanvasProject } from '../src/infinite-canvas/stores/canvas/use-canvas-store';
import { hydrateCanvasAccount, selectCanvasAccount } from '../src/infinite-canvas/lib/canvas-account';
import { useConfigStore } from '../src/infinite-canvas/stores/use-config-store';
import { applyPlatformChannel, buildPlatformChannel } from '../src/infinite-canvas/services/api/platform-bridge';
import { useAgentStore } from '../src/infinite-canvas/stores/use-agent-store';

const project = (id: string): CanvasProject => ({ id, title: id, createdAt: '', updatedAt: '', deletedAt: '', nodes: [{ id: `${id}-node`, type: 'text', title: `${id}-node`, position: { x: 0, y: 0 }, width: 200, height: 100, metadata: { content: `${id}-content` } }], connections: [], chatSessions: [], activeChatId: null, backgroundMode: 'lines', showImageInfo: false, viewport: { x: 37, y: 59, k: 1.7 } } as CanvasProject);
const mount = () => {
  const router = createMemoryRouter([{ path: '/canvas/:id', element: <CanvasPage /> }, { path: '/canvas', element: <div>projects</div> }], { initialEntries: ['/canvas/A'] });
  render(<RouterProvider router={router} />);
  return router;
};

describe('actual canvas project lifecycle', () => {
  beforeEach(async () => {
    vi.stubGlobal('ResizeObserver', class { observe = seam.observe; disconnect = vi.fn(); });
    selectCanvasAccount(null, null);
    selectCanvasAccount('token', 'owner');
    await hydrateCanvasAccount();
    useCanvasStore.setState({ hydrated: true, projects: [project('A'), project('B')] });
    seam.hydrate.mockReset().mockImplementation(async nodes => nodes);
  });
  afterEach(() => { cleanup(); selectCanvasAccount(null, null); vi.unstubAllGlobals(); });

  it('ignores late restores, never saves old nodes under the next ID, and observes the mounted container without recentering', async () => {
    let resolve!: (nodes: CanvasNodeData[]) => void;
    seam.hydrate.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const router = mount();
    await waitFor(() => expect(seam.hydrate).toHaveBeenCalledTimes(1));
    await act(() => router.navigate('/canvas/B'));
    await screen.findByText('B-content');
    await act(async () => { resolve(project('A').nodes); });
    expect(screen.queryByText('A-content')).toBeNull();
    expect(useCanvasStore.getState().openProject('B')?.nodes[0].id).toBe('B-node');
    expect(seam.observe).toHaveBeenCalledWith(screen.getByTestId('surface'));
    expect(JSON.parse(screen.getByTestId('surface').dataset.viewport!)).toEqual({ x: 37, y: 59, k: 1.7 });
  });

  it('shows recoverable restore errors instead of a permanent loading shell', async () => {
    seam.hydrate.mockRejectedValueOnce(new Error('broken blob'));
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent('broken blob');
    fireEvent.click(screen.getByText('重试恢复'));
    await screen.findByText('A-content');
  });

  it('never writes a previously loaded project into the next ID during its restore', async () => {
    const router = mount();
    await screen.findByText('A-content');
    let resolveB!: (nodes: CanvasNodeData[]) => void;
    seam.hydrate.mockImplementationOnce(() => new Promise(done => { resolveB = done; }));
    await act(() => router.navigate('/canvas/B'));
    expect(useCanvasStore.getState().openProject('B')?.nodes[0].metadata?.content).toBe('B-content');
    await act(async () => { resolveB(project('B').nodes); });
    await screen.findByText('B-content');
  });

  it('keeps the canvas usable without mounting or exposing an Agent panel', async () => {
    mount();
    await screen.findByTestId('surface');
    expect(screen.queryByRole('button', { name: 'Agent' })).toBeNull();
    expect(screen.queryByText('实际懒加载 Agent 面板')).toBeNull();
    expect(seam.agentLoaded).not.toHaveBeenCalled();
  });
  it('invalidates an old retry even when the provider ignores AbortSignal', async () => {
    const a = project('A');
    a.nodes[0] = { ...a.nodes[0], type: 'image', metadata: { prompt: 'draw', model: 'platform::p|image', generationType: 'generation', status: 'error' } } as CanvasNodeData;
    useCanvasStore.setState({ projects: [a, project('B')] });
    useConfigStore.setState(state => ({ config: { ...state.config, ...applyPlatformChannel(state.config, buildPlatformChannel([{ provider: 'p', models: ['image'] }])) } }));
    let finishOld!: (result: unknown) => void;
    seam.request.mockImplementationOnce(() => new Promise(done => { finishOld = done; })).mockResolvedValueOnce([{ id: 'new', dataUrl: 'new-result' }]);
    seam.uploaded.mockImplementation(async (url: string) => ({ url, storageKey: 'image:new', width: 100, height: 100, bytes: 1, mimeType: 'image/png' }));
    mount();
    fireEvent.click(await screen.findByText('重试节点'));
    await waitFor(() => expect(seam.request).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText('重试节点'));
    await screen.findByText('new-result');
    await act(async () => { finishOld([{ id: 'old', dataUrl: 'old-result' }]); });
    expect(screen.queryByText('old-result')).toBeNull();
    expect(seam.uploaded).not.toHaveBeenCalledWith('old-result', expect.anything());
  });

  it('aborts in-flight generation when navigating to a different project', async () => {
    const a = project('A');
    a.nodes[0] = { ...a.nodes[0], type: 'image', metadata: { prompt: 'draw', model: 'platform::p|image', generationType: 'generation', status: 'error' } } as CanvasNodeData;
    useCanvasStore.setState({ projects: [a, project('B')] });
    useConfigStore.setState(state => ({ config: { ...state.config, ...applyPlatformChannel(state.config, buildPlatformChannel([{ provider: 'p', models: ['image'] }])) } }));
    let finish!: (result: unknown) => void;
    let signal!: AbortSignal;
    seam.request.mockImplementationOnce((_config, _prompt, options) => { signal = options.signal; return new Promise(done => { finish = done; }); });
    const router = mount();
    fireEvent.click(await screen.findByText('重试节点'));
    await waitFor(() => expect(signal).toBeDefined());
    await act(() => router.navigate('/canvas/B'));
    expect(signal.aborted).toBe(true);
    await act(async () => { finish([{ id: 'old', dataUrl: 'old-account-result' }]); });
    await screen.findByText('B-content');
    expect(useCanvasStore.getState().openProject('B')?.nodes[0].metadata?.content).toBe('B-content');
  });

  it('stops a request and prevents its late result from overwriting a subsequent generation', async () => {
    const a = project('A');
    a.nodes[0] = { ...a.nodes[0], type: 'config', metadata: { prompt: 'draw', model: 'platform::p|image', count: 1 } } as CanvasNodeData;
    useCanvasStore.setState({ projects: [a] });
    useConfigStore.setState(state => ({ config: { ...state.config, ...applyPlatformChannel(state.config, buildPlatformChannel([{ provider: 'p', models: ['image'] }])) } }));
    let finish!: (result: unknown) => void;
    let oldSignal!: AbortSignal;
    seam.request.mockImplementationOnce((_config, _prompt, options) => { oldSignal = options.signal; return new Promise(done => { finish = done; }); })
      .mockResolvedValueOnce([{ id: 'fresh', dataUrl: 'fresh-result' }]);
    seam.uploaded.mockImplementation(async (url: string) => ({ url, storageKey: 'image:new', width: 100, height: 100, bytes: 1, mimeType: 'image/png' }));
    mount();
    fireEvent.click(await screen.findByText('开始生成'));
    await waitFor(() => expect(oldSignal).toBeDefined());
    fireEvent.click(screen.getByText('停止生成'));
    expect(oldSignal.aborted).toBe(true);
    fireEvent.click(screen.getByText('开始生成'));
    // The generated child may be culled outside jsdom's zero-sized viewport; inspect the persisted component result.
    await waitFor(() => expect(useCanvasStore.getState().projects[0].nodes.some(node => node.metadata?.content === 'fresh-result')).toBe(true));
    await act(async () => { finish([{ id: 'stopped', dataUrl: 'stopped-result' }]); });
    expect(screen.queryByText('stopped-result')).toBeNull();
    expect(useCanvasStore.getState().projects[0].nodes.some(node => node.metadata?.content === 'fresh-result')).toBe(true);
  });
});
