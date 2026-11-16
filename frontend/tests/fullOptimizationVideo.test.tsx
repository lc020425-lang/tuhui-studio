import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), detail: vi.fn(), providers: vi.fn() }));
vi.mock('../src/api', () => ({ getVideoGenerations: api.list, createVideoGeneration: api.create, getVideoGeneration: api.detail, getVideoModelProviders: api.providers, uploadVideoImage: vi.fn(), providerModelLabel: (_: unknown, model: string) => model }));
vi.mock('../src/components/agent/TeamSkillPicker', () => ({ TeamSkillPicker: () => null }));
vi.mock('../src/components/layout/PageToolbar', () => ({ PageToolbar: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
import { VideoPage } from '../src/pages/VideoPage';
const video = { id: 'v1', provider: 'p', model: 'm', prompt: '风景', status: 'queued', progress: 0, width: 1152, height: 648, numFrames: 121, createdAt: '2026-10-29T00:00:00Z', videoUrl: '', acceptanceState: 'accepted' };
beforeEach(() => { vi.resetAllMocks(); api.list.mockResolvedValue({ items: [] }); api.providers.mockResolvedValue([{ provider: 'p', models: ['m'], capabilities: { m: { textToVideo: true } }, videoOptions: { m: { kind:'agnes',sizes:[{label:'16:9',width:1152,height:648,aspectRatio:'16:9'}] } } }]); });
afterEach(cleanup);
async function mount() { await act(async () => { render(<MemoryRouter><VideoPage /></MemoryRouter>); }); fireEvent.change(screen.getByRole('textbox', { name: /视频提示词/ }), { target: { value: '风景' } }); }
async function submit() { await act(async () => { fireEvent.click(screen.getByRole('button', { name: '生成视频' })); }); }
describe('视频幂等与未知受理', () => {
  it('网络错误不自动重发，用户显式重试复用requestKey', async () => {
    api.create.mockRejectedValueOnce(new Error('网络断开')).mockResolvedValueOnce(video);
    await mount(); await submit();
    expect(api.create).toHaveBeenCalledTimes(1);
    const first = api.create.mock.calls[0][0].requestKey;
    expect(first).toEqual(expect.any(String));
    await submit();
    expect(api.create.mock.calls[1][0].requestKey).toBe(first);
  });
  it('受理未知持久记录明确待核对且同表单不能再提交', async () => {
    api.create.mockResolvedValue({ ...video, acceptanceState: 'unknown_acceptance' });
    await mount(); await submit();
    expect(screen.getByRole('button', { name: '生成视频' })).toBeDisabled();
    expect(screen.getAllByText(/受理未知|受理结果未知/).length).toBeGreaterThan(0);
    expect(api.create).toHaveBeenCalledTimes(1);
  });
  it('新任务或变更业务参数使用新requestKey', async () => {
    api.create.mockResolvedValue(video);
    await mount(); await submit();
    fireEvent.change(screen.getByRole('textbox', { name: /视频提示词/ }), { target: { value: '新的风景' } });
    await submit();
    expect(api.create.mock.calls[1][0].requestKey).not.toBe(api.create.mock.calls[0][0].requestKey);
  });
});
