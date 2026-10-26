import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readApplicationProfile } from '../src/contexts/ApplicationProfile';
import { usePublicSiteConfig } from '../src/hooks/usePublicSiteConfig';

const getConfig = vi.hoisted(() => vi.fn());
vi.mock('../src/api', () => ({ getPublicSiteConfig: getConfig }));
beforeEach(() => getConfig.mockReset());
afterEach(cleanup);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

describe('application edition metadata', () => {
  it('retains team compatibility for servers without the new metadata', () => {
    expect(readApplicationProfile({ site_name: 'Existing site' })).toEqual({ edition: 'team', label: '团队版', teamName: '我的团队', legacy: true });
  });

  it('uses the actual edition rather than an arbitrary server label', () => {
    expect(readApplicationProfile({ app_edition: 'personal', edition_label: '团队版', team_name: 'Do not show' }))
      .toEqual({ edition: 'personal', label: '个人版', teamName: '', legacy: false });
    expect(readApplicationProfile({ app_edition: 'team', team_name: '  电商设计组  ' }).teamName).toBe('电商设计组');
  });

  it.each(['', 'enterprise', 'PERSONAL'])('does not silently interpret the invalid explicit mode %s as team', mode => {
    expect(() => readApplicationProfile({ app_edition: mode })).toThrow('运行模式响应无效');
  });
});

describe('public configuration request lifecycle', () => {
  it('keeps mode unknown on failure and accepts a confirmed mode after retry', async () => {
    getConfig.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ app_edition: 'personal' });
    const { result } = renderHook(usePublicSiteConfig);
    await waitFor(() => expect(result.current.error).toBe('运行模式暂时无法读取'));
    expect(result.current.profile).toBeNull();
    await act(() => result.current.reload());
    expect(result.current.profile?.edition).toBe('personal');
    expect(result.current.error).toBe('');
  });

  it('keeps a confirmed personal edition when a later fetch fails', async () => {
    getConfig.mockResolvedValueOnce({ app_edition: 'personal', site_name: 'My studio' }).mockRejectedValueOnce(new Error('offline'));
    const { result } = renderHook(usePublicSiteConfig);
    await waitFor(() => expect(result.current.profile?.edition).toBe('personal'));
    await act(() => result.current.reload());
    expect(result.current.profile?.edition).toBe('personal');
    expect(result.current.config.site_name).toBe('My studio');
    expect(result.current.error).not.toBe('');
  });

  it('does not replace a newer confirmed personal edition with a slow prior team response', async () => {
    const old = deferred<Record<string, string>>();
    getConfig.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ app_edition: 'personal' });
    const { result } = renderHook(usePublicSiteConfig);
    await act(() => result.current.reload());
    expect(result.current.profile?.edition).toBe('personal');
    await act(async () => old.resolve({ app_edition: 'team' }));
    expect(result.current.profile?.edition).toBe('personal');
    expect(result.current.loading).toBe(false);
  });

  it('does not render a malformed response as a successful team configuration', async () => {
    getConfig.mockResolvedValueOnce(null);
    const { result } = renderHook(usePublicSiteConfig);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.profile).toBeNull();
    expect(result.current.error).not.toBe('');
  });

  it('ignores late completion after the page is unmounted', async () => {
    const old = deferred<Record<string, string>>();
    getConfig.mockReturnValueOnce(old.promise);
    const { result, unmount } = renderHook(usePublicSiteConfig);
    unmount();
    await act(async () => old.resolve({ app_edition: 'personal' }));
    expect(result.current.profile).toBeNull();
  });
});
