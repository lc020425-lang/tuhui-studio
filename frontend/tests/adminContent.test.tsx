import type * as ActualApi from '../src/api';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  prompts: vi.fn(), savePrompts: vi.fn(), saveProxy: vi.fn(), refresh: vi.fn(),
  skills: vi.fn(), saveSkill: vi.fn(), saveSkills: vi.fn(), removeSkill: vi.fn(), importSkill: vi.fn(), download: vi.fn(),
  logs: vi.fn(), removeImage: vi.fn(), removeVideo: vi.fn(),
}));
vi.mock('../src/api', async original => ({
  ...await original<typeof ActualApi>(),
  getAdminPromptLibrarySources: api.prompts, updateAdminPromptLibrarySources: api.savePrompts,
  updateAdminPromptLibraryFetchProxy: api.saveProxy, refreshAdminPromptLibrary: api.refresh,
  getAdminAgentSkills: api.skills, updateAdminAgentSkill: api.saveSkill, updateAdminAgentSkills: api.saveSkills,
  deleteAdminAgentSkill: api.removeSkill, importAdminSkillFromUrl: api.importSkill, downloadAdminAgentSkills: api.download,
  getLogs: api.logs, deleteImage: api.removeImage, deleteVideo: api.removeVideo,
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
import { PromptLibraryTab } from '../src/components/admin/PromptLibraryTab';
import { LogsTab } from '../src/components/admin/LogsTab';

const source = { id: 'one', name: 'Source One', url: 'https://source.test/list.json', homepage: 'https://source.test', enabled: true, custom: true };
const backendError = (message: string) => Object.assign(new Error('HTTP 503'), { response: { data: { error: message } } });
beforeEach(() => { vi.spyOn(window, 'confirm').mockReturnValue(true); });
afterEach(cleanup);

describe('prompt and generation-log tab behavior', () => {
  it('prompt sources, proxy and partial refresh failures remain independently editable and retryable', async () => {
    api.prompts.mockResolvedValue({ sources: [source], fetchProxy: { enabled: false, prefix: 'https://proxy.test/' } });
    api.savePrompts.mockResolvedValue({ sources: [{ ...source, enabled: false }] });
    api.saveProxy.mockResolvedValue({ fetchProxy: { enabled: true, prefix: 'https://proxy.test/' } });
    api.refresh.mockResolvedValue({ total: 0, partial: true, sources: [{ id: 'one', name: 'Source One', count: 0, lastError: 'Source timeout', stale: true, lastSuccessAt: '' }] });
    render(<PromptLibraryTab />);
    await screen.findByDisplayValue('Source One');
    fireEvent.click(screen.getByRole('button', { name: '已启用' }));
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(api.savePrompts).toHaveBeenCalledWith([{ ...source, enabled: false }]));
    fireEvent.click(screen.getByRole('checkbox', { name: '走代理拉取' }));
    fireEvent.click(screen.getByRole('button', { name: '保存代理设置' }));
    await waitFor(() => expect(api.saveProxy).toHaveBeenCalledWith({ enabled: true, prefix: 'https://proxy.test/' }));
    fireEvent.click(screen.getByRole('button', { name: '刷新全部来源' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Source timeout');
    expect(screen.getByRole('button', { name: '刷新全部来源' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '删除Source One' }));
    expect(screen.queryByDisplayValue('Source One')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '新增来源' }));
    expect(screen.getByDisplayValue('新提示词源')).toBeInTheDocument();
  });

  it('log pagination retries the failed target page and deletes image/video through the correct APIs', async () => {
    const image = { id: 'same-id', kind: 'image', prompt: 'image prompt', provider: 'custom-11111111-2222-3333-4444-555555666666', providerLabel: '团队图像渠道', model: 'image-model', username: 'designer', userDisplayName: '设计同事', status: 'completed', duration: 1, createdAt: '2026-01-01', diagnostics: JSON.stringify({ timings: { request: 12, generate: 3400, download: 800 } }) };
    const video = { ...image, kind: 'video', prompt: 'video prompt', username: 'reviewer', userDisplayName: null };
    api.logs.mockReset().mockResolvedValue({ items: [image, video], total: 21, page: 1, totalPages: 2 });
    api.removeImage.mockResolvedValue({ success: true }); api.removeVideo.mockResolvedValue({ success: true });
    render(<LogsTab active />);
    await screen.findByText('image prompt');
    expect(screen.getByRole('columnheader', { name: '生成用户' })).toBeInTheDocument();
    expect(screen.getAllByText('团队图像渠道')).toHaveLength(2);
    expect(screen.getByText('设计同事')).toBeInTheDocument();
    expect(screen.getByText('@designer')).toBeInTheDocument();
    expect(screen.getByText('reviewer')).toBeInTheDocument();
    expect(screen.queryByText(image.provider)).toBeNull();
    expect(screen.getByText('上游请求 0.0s · 模型生成 3.4s · 回传保存 0.8s')).toBeInTheDocument();
    api.logs.mockRejectedValueOnce(backendError('Log page two failed')).mockResolvedValueOnce({ items: [image, video], total: 21, page: 2, totalPages: 2 });
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Log page two failed');
    fireEvent.click(screen.getByRole('button', { name: '重试生成日志' }));
    await screen.findByText('共 21 条，第 2 / 2 页');
    expect(api.logs.mock.calls.slice(-2)).toEqual([[{ page: 2, limit: 20 }], [{ page: 2, limit: 20 }]]);
    fireEvent.click(screen.getByRole('button', { name: '删除图片日志 same-id' }));
    await waitFor(() => expect(api.removeImage).toHaveBeenCalledWith('same-id'));
    await waitFor(() => expect(screen.getByRole('button', { name: '删除视频日志 same-id' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '删除视频日志 same-id' }));
    await waitFor(() => expect(api.removeVideo).toHaveBeenCalledWith('same-id'));
    api.logs.mockResolvedValueOnce({ items: [video], total: 1, page: 1, totalPages: 1 });
    fireEvent.click(screen.getByRole('button', { name: '视频' }));
    await waitFor(() => expect(api.logs).toHaveBeenLastCalledWith({ page: 1, limit: 20, kind: 'video' }));
  });
});
