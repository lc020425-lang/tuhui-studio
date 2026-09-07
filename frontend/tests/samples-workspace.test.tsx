import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { useUserStore } from '../src/store';
import { sessionIdentity } from '../src/features/creation/scope';
import { WorkspaceEditor } from '../src/features/creation/WorkspaceEditor';
import type { WorkspaceView } from '../src/features/creation/types';

const schemeId = '40000000-0000-4000-8000-000000000001';
const assetId = '50000000-0000-4000-8000-000000000001';
const assetVersionId = '60000000-0000-4000-8000-000000000001';
const content = { title: '保留的已采用方向', palette: '白', background: '棚拍', lighting: '柔光', composition: '居中', purpose: '主图', prompt: '保持产品形状', risks: [] };
const result = { assetId, assetVersionId, previewPath: `/api/assets/${assetId}/versions/${assetVersionId}/preview`, contentPath: `/api/assets/${assetId}/versions/${assetVersionId}/content` };
function workspace(selected = true): WorkspaceView {
  return { scheme: { id: schemeId, projectId: 'project', platformId: 'platform', name: '试样方案', visibility: 'private', ownerId: 'owner', createdById: 'owner' },
    revision: 7, inputRevision: 3, stage: 'samples', managed: true, legacyDraftPresent: false,
    inputs: { requirements: '原始需求', productFacts: '保留产品基准图', modelSelection: '', references: [], skill: null },
    references: [], skill: null, dependencyWarnings: [], selectedDirection: selected ? { id: 'choice', runId: 'run', directionId: 'direction', inputRevision: 3, content } : null,
    runs: [], runsHasMore: false, nextPhaseAvailable: false };
}
function samples() {
  return { revision: 7, inputRevision: 3, directionChoiceId: 'choice', models: [{ selection: 'provider:model', label: '图片模型', sizes: [{ value: '1536x864', width: 1536, height: 864, label: '1536 × 864（16:9）' }], qualities: ['medium'], maxReferences: 1 }], blockers: [], selectedSample: null,
    batches: [{ id: 'batch', inputRevision: 3, stale: false, createdAt: '2026-09-06T00:00:00Z', modelSelection: 'provider:model', size: '1536x864', quality: 'medium', references: [], jobs: [{ id: 'job', ordinal: 1, status: 'succeeded', modelAttempts: 1, storageAttempts: 1, errorCode: null, createdAt: '2026-09-06T00:00:00Z', finishedAt: '2026-09-06T00:01:00Z', result }] }], page: 1, hasMore: false, canReconcile: false };
}
const originalAdapter = api.defaults.adapter;
if (!URL.createObjectURL) URL.createObjectURL = () => '';
if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};
let reads: number;
let current: WorkspaceView;
let selection: Promise<unknown> | null;
let calls: InternalAxiosRequestConfig[];
beforeEach(() => {
  current = workspace(); reads = 0; selection = null; calls = [];
  useUserStore.setState({ token: 'isolated-user-fixture', userId: 'owner', roles: ['operator'], permissions: null });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:isolated-sample');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const adapter: AxiosAdapter = async config => {
    calls.push(config);
    let data: unknown;
    if (config.url === `/creation/schemes/${schemeId}`) { reads++; data = current; }
    else if (config.url === `/creation/schemes/${schemeId}/samples`) data = current.selectedDirection ? samples() : { ...samples(), directionChoiceId: null, models: [], blockers: ['direction_required', 'image_task_contract_missing', 'api_key_not_configured'], batches: [] };
    else if (config.url === `/creation/schemes/${schemeId}/sample-selection`) data = selection ? await selection : { ...samples(), revision: 8, selectedSample: { ...result, id: 'selected', jobId: 'job', batchId: 'batch' } };
    else if (config.url === `/assets/${assetId}`) data = { id: assetId, versions: [{ id: assetVersionId, ...result, name: '试样', mime: 'image/png', number: 1 }] };
    else if (config.url === `/assets/${assetId}/versions/${assetVersionId}/preview`) data = new Blob(['fixture'], { type: 'image/png' });
    else throw new AxiosError(`Unexpected isolated request: ${config.url}`, 'ERR_NETWORK', config);
    return { data, status: 200, statusText: 'OK', headers: {}, config };
  };
  api.defaults.adapter = adapter;
});
afterEach(() => { cleanup(); api.defaults.adapter = originalAdapter; vi.unstubAllGlobals(); });
const mount = () => render(<WorkspaceEditor identity={sessionIdentity()} schemeId={schemeId} projectId="project" platforms={[]} catalog={null} catalogError="" onScope={() => {}} onDirty={() => {}} confirmDiscard={action => action()} onScheme={() => {}} refreshCatalog={() => {}} />);

describe('persistent samples workspace integration (isolated only)', () => {
  it('shows the real disabled entry without a direction, contract or Key', async () => {
    current = workspace(false); mount();
    expect(await screen.findByRole('heading', { name: '持久图片试样' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '提交新一轮试样' })).toBeDisabled();
    expect(screen.getByText(/请先采用当前输入版本的文字方向/)).toBeInTheDocument();
    expect(screen.getByText(/尚无可调用的图片模型/)).toBeInTheDocument();
    expect(screen.queryByText(/持久图片任务尚未接入/)).not.toBeInTheDocument();
  });
  it('keeps adopted direction details and refreshes the parent only after successful selection', async () => {
    mount();
    await screen.findByText(content.title);
    const choose = await screen.findByRole('button', { name: '采用试样 1' });
    await waitFor(() => expect(choose).toBeEnabled()); fireEvent.click(choose);
    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByText(content.title)).toBeInTheDocument();
    expect(calls.filter(c => c.method !== 'get').map(c => [c.url, JSON.parse(c.data)])).toEqual([[`/creation/schemes/${schemeId}/sample-selection`, { revision: 7, jobId: 'job' }]]);
    expect(screen.queryByRole('button', { name: /生成整套|开始整套/ })).not.toBeInTheDocument();
  });
  it('does not replace unsaved inputs when editing while selection is in flight', async () => {
    let resolve!: (value: unknown) => void;
    selection = new Promise(done => { resolve = done; }); mount();
    const choose = await screen.findByRole('button', { name: '采用试样 1' });
    await waitFor(() => expect(choose).toBeEnabled()); fireEvent.click(choose);
    await waitFor(() => expect(calls.some(c => c.url?.endsWith('/sample-selection'))).toBe(true));
    fireEvent.change(screen.getByLabelText('创作需求'), { target: { value: '选择期间未保存的需求' } });
    await act(async () => { resolve({ ...samples(), revision: 8, selectedSample: { ...result, id: 'selected', jobId: 'job', batchId: 'batch' } }); });
    expect(screen.getByLabelText('创作需求')).toHaveValue('选择期间未保存的需求');
    expect(reads).toBe(1);
    expect(await screen.findByText(/已保留未保存输入/)).toBeInTheDocument();
  });
});
