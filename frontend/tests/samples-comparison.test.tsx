import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { useUserStore } from '../src/store';
import { sessionIdentity } from '../src/features/creation/scope';
import { SamplesPanel } from '../src/features/samples/SamplesPanel';
import type { SampleBatch, SampleResult, SamplesView } from '../src/features/samples/types';

const root = '/creation/schemes/compare-scheme/samples';
const resultAsset = '50000000-0000-4000-8000-000000000001';
const resultVersion = '60000000-0000-4000-8000-000000000001';
const sourceAsset = '50000000-0000-4000-8000-000000000002';
const historicalVersion = '60000000-0000-4000-8000-000000000002';
const latestVersion = '60000000-0000-4000-8000-000000000099';
const paths = (assetId: string, assetVersionId: string): SampleResult => ({ assetId, assetVersionId, previewPath: `/api/assets/${assetId}/versions/${assetVersionId}/preview`, contentPath: `/api/assets/${assetId}/versions/${assetVersionId}/content` });
const source = () => ({ ...paths(sourceAsset, historicalVersion), role: 'product-subject' as const, label: '生成时的历史产品图', available: true });
function batch(): SampleBatch {
  return { id: 'historical-batch', inputRevision: 1, stale: true, createdAt: '2026-09-06T00:00:00Z', modelSelection: 'fixture:image', size: '1536x864', quality: 'medium',
    references: [source()], jobs: [{ id: 'success', ordinal: 1, status: 'succeeded', createdAt: '2026-09-06T00:00:00Z', finishedAt: '2026-09-06T00:01:00Z', modelAttempts: 1, storageAttempts: 1, errorCode: null, result: paths(resultAsset, resultVersion) }] };
}
let currentBatch: SampleBatch;
let calls: InternalAxiosRequestConfig[];
let historicalReadable: boolean;
const originalAdapter = api.defaults.adapter;
if (!URL.createObjectURL) URL.createObjectURL = () => '';
if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {};
beforeEach(() => {
  calls = []; currentBatch = batch(); historicalReadable = true;
  useUserStore.setState({ token: 'isolated-comparison', userId: 'owner', roles: ['operator'], permissions: null });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:isolated-comparison');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const version = (assetId: string, id: string) => ({ ...paths(assetId, id), assetId, id, name: '资产', number: 1, mime: 'image/png', width: 1024, height: 1024, bytes: 7, checksum: 'fixture', description: '', createdById: 'owner', createdAt: '2026-09-06T00:00:00Z' });
  const adapter: AxiosAdapter = async config => {
    calls.push(config); let data: unknown;
    if (config.url === root) data = { revision: 5, inputRevision: 2, directionChoiceId: 'current-choice', models: [], blockers: [], selectedSample: null, batches: [currentBatch], page: 1, hasMore: false, canReconcile: false } satisfies SamplesView;
    else if (config.url === `/assets/${resultAsset}`) data = { id: resultAsset, versions: [version(resultAsset, resultVersion)] };
    else if (config.url === `/assets/${sourceAsset}`) data = { id: sourceAsset, versions: [version(sourceAsset, latestVersion), ...(historicalReadable ? [version(sourceAsset, historicalVersion)] : [])] };
    else if ([`/assets/${resultAsset}/versions/${resultVersion}/preview`, `/assets/${sourceAsset}/versions/${historicalVersion}/preview`].includes(config.url ?? '')) data = new Blob(['fixture'], { type: 'image/png' });
    else throw new AxiosError(`Unexpected isolated request: ${config.url}`, 'ERR_NETWORK', config);
    return { data, status: 200, statusText: 'fixture', headers: {}, config };
  };
  api.defaults.adapter = adapter;
});
afterEach(() => { cleanup(); vi.useRealTimers(); api.defaults.adapter = originalAdapter; });
const mount = () => render(<SamplesPanel schemeId="compare-scheme" identity={sessionIdentity()} revision={5} inputRevision={2} parentBlocked={{ dirty: false, busy: false, needsRefresh: false, read: false }} onWorkspaceChanged={() => {}} />);
async function compare() { fireEvent.click(await screen.findByRole('button', { name: '与生成时产品图对比' })); return screen.getByRole('dialog', { name: '与生成时产品图对比' }); }

describe('immutable historical product fidelity comparison', () => {
  it('compares a stale result only to the batch snapshot exact product-subject version, never the latest asset', async () => {
    currentBatch.references.push({ ...source(), role: 'scene-reference', label: '不能当作产品来源的场景' }, { ...source(), role: 'product-detail', label: '不是产品主体的细节' });
    mount(); await screen.findByRole('img');
    expect(calls.some(config => config.url === `/assets/${sourceAsset}`)).toBe(false);
    const dialog = await compare();
    await waitFor(() => expect(within(dialog).getAllByRole('img')).toHaveLength(2));
    expect(within(dialog).getByText('生成时的历史产品图')).toBeInTheDocument();
    expect(within(dialog).getByRole('img', { name: '生成时产品图：生成时的历史产品图' })).toHaveAttribute('src', 'blob:isolated-comparison');
    expect(within(dialog).queryByText(/不能当作产品来源|不是产品主体/)).not.toBeInTheDocument();
    expect(calls.some(config => config.url?.includes(`/versions/${historicalVersion}/preview`))).toBe(true);
    expect(calls.some(config => config.url?.includes(`/versions/${latestVersion}/`))).toBe(false);
    expect(calls.every(config => config.method === 'get')).toBe(true);
  });
  it.each(['missing', 'denied', 'missing-path'] as const)('reports %s references unavailable without using a replacement', async condition => {
    if (condition === 'missing') currentBatch.references = [];
    if (condition === 'denied') currentBatch.references = [{ ...source(), available: false, label: '不应显示的失权标签' }];
    if (condition === 'missing-path') currentBatch.references = [{ ...source(), previewPath: null, contentPath: null }];
    mount(); const dialog = await compare();
    expect(within(dialog).getByText(/生成时产品图不可用/)).toBeInTheDocument();
    expect(within(dialog).getByText(/不会使用工作区当前素材或最新版本替代/)).toBeInTheDocument();
    expect(within(dialog).queryByText('不应显示的失权标签')).not.toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('img', { name: '本轮结果图' })).toBeInTheDocument());
    expect(calls.some(config => config.url === `/assets/${sourceAsset}`)).toBe(false);
  });
  it('does not silently substitute the latest version when the referenced historical version is gone', async () => {
    historicalReadable = false; mount(); const dialog = await compare();
    expect(await within(dialog).findByText(/生成时产品图不可用/)).toBeInTheDocument();
    expect(within(dialog).queryByText('生成时的历史产品图')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('img', { name: '本轮结果图' })).toBeInTheDocument();
    expect(calls.some(config => config.url?.startsWith(`/assets/${sourceAsset}/versions/`))).toBe(false);
  });
  it('removes a masked historical reference from an already-open comparison after a GET poll', async () => {
    vi.useFakeTimers();
    currentBatch.jobs.push({ ...currentBatch.jobs[0], id: 'still-running', ordinal: 2, status: 'generating', result: null });
    mount(); await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole('button', { name: '与生成时产品图对比' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getAllByRole('img')).toHaveLength(2);
    currentBatch = { ...currentBatch, references: [{ ...source(), label: '', available: false, previewPath: null, contentPath: null }] };
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(within(dialog).getByText(/生成时产品图不可用/)).toBeInTheDocument();
    expect(within(dialog).getAllByRole('img')).toHaveLength(1);
    expect(within(dialog).queryByText('生成时的历史产品图')).not.toBeInTheDocument();
    expect(URL.revokeObjectURL).toHaveBeenCalled();
    expect(calls.every(config => config.method === 'get')).toBe(true);
  });
  it('drops the comparison and releases private Blob URLs when the role changes', async () => {
    mount(); const dialog = await compare();
    await waitFor(() => expect(within(dialog).getAllByRole('img')).toHaveLength(2));
    act(() => useUserStore.setState({ roles: ['admin'] }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:isolated-comparison');
  });
});
