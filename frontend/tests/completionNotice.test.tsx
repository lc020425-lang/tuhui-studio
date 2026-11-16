import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import toast from 'react-hot-toast';
import { CompletionNoticeButton } from '../src/components/layout/CompletionNoticeButton';
import { clearGenerationNoticeRequests, noticeGenerationFinished as sendGenerationFinished, setCompletionNoticesEnabled, trackGenerationRequest } from '../src/services/completionNotice';

let noticeRequest = 0;
function noticeGenerationFinished(outcome: 'completed' | 'failed') {
  const key = `fixture-request-${++noticeRequest}`;
  trackGenerationRequest('fixture-user', key);
  sendGenerationFinished(outcome, 'fixture-user', key);
}

vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
let permission: NotificationPermission;
let hidden = false;
let focused = true;
const ask = vi.fn<() => Promise<NotificationPermission>>();
const created: FakeNotification[] = [];
class FakeNotification {
  static get permission() { return permission; }
  static requestPermission = ask;
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(public title: string, public options: NotificationOptions) { created.push(this); }
}

beforeEach(() => {
  hidden = false;
  focused = true;
  permission = 'default';
  created.length = 0;
  clearGenerationNoticeRequests();
  localStorage.clear();
  setCompletionNoticesEnabled(true);
  document.title = '图绘';
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused && !hidden);
  vi.stubGlobal('Notification', FakeNotification);
  ask.mockReset();
  ask.mockImplementation(async () => { permission = 'granted'; return permission; });
});
afterEach(() => {
  focused = true;
  hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('generation completion browser notifications', () => {
  it('ignores historical results and placeholders that were never submitted in this tab', () => {
    permission = 'granted';
    hidden = true;
    sendGenerationFinished('completed', 'fixture-user', 'old-request');
    sendGenerationFinished('failed', 'fixture-user');
    expect(created).toHaveLength(0);
    expect(document.title).toBe('图绘');
  });

  it('announces a submitted task once despite duplicate polling and retries', () => {
    permission = 'granted';
    hidden = true;
    trackGenerationRequest('fixture-user', 'submitted-once');
    sendGenerationFinished('completed', 'fixture-user', 'submitted-once');
    sendGenerationFinished('completed', 'fixture-user', 'submitted-once');
    trackGenerationRequest('fixture-user', 'submitted-once');
    sendGenerationFinished('failed', 'fixture-user', 'submitted-once');
    expect(created).toHaveLength(1);
    expect(document.title).toBe('(1) 新结果 · 图绘');
  });

  it('does not replay a foreground completion after the tab loses focus', () => {
    permission = 'granted';
    trackGenerationRequest('fixture-user', 'finished-while-focused');
    sendGenerationFinished('completed', 'fixture-user', 'finished-while-focused');
    hidden = true;
    sendGenerationFinished('completed', 'fixture-user', 'finished-while-focused');
    expect(created).toHaveLength(0);
    expect(document.title).toBe('图绘');
  });

  it('keeps another account from announcing the same request key', () => {
    permission = 'granted';
    hidden = true;
    trackGenerationRequest('fixture-user', 'account-request');
    sendGenerationFinished('completed', 'other-user', 'account-request');
    expect(created).toHaveLength(0);
    sendGenerationFinished('completed', 'fixture-user', 'account-request');
    expect(created).toHaveLength(1);
  });

  it('does not announce restored results after the request tracker has been cleared', () => {
    permission = 'granted';
    hidden = true;
    trackGenerationRequest('fixture-user', 'previous-session-request');
    clearGenerationNoticeRequests();
    sendGenerationFinished('completed', 'fixture-user', 'previous-session-request');
    expect(created).toHaveLength(0);
    expect(document.title).toBe('图绘');
  });

  it('asks only after an explicit click and reflects the granted state', async () => {
    render(<CompletionNoticeButton />);
    expect(ask).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '开启生图完成通知' }));
    expect(await screen.findByRole('button', { name: '关闭生图完成通知' })).toHaveAttribute('aria-pressed', 'true');
    expect(ask).toHaveBeenCalledOnce();
  });

  it('explains blocked permission without repeatedly requesting it', () => {
    permission = 'denied';
    render(<CompletionNoticeButton />);
    fireEvent.click(screen.getByRole('button', { name: '生图完成通知已被浏览器阻止' }));
    expect(ask).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('网站设置'));
    hidden = true;
    noticeGenerationFinished('completed');
    expect(created).toHaveLength(0);
    expect(document.title).toContain('新结果');
  });

  it('lets users turn notifications off and on without re-requesting permission', async () => {
    permission = 'granted';
    render(<CompletionNoticeButton />);
    fireEvent.click(screen.getByRole('button', { name: '关闭生图完成通知' }));
    hidden = true;
    noticeGenerationFinished('completed');
    expect(created).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '开启生图完成通知' }));
    await screen.findByRole('button', { name: '关闭生图完成通知' });
    noticeGenerationFinished('completed');
    expect(created).toHaveLength(1);
    expect(ask).not.toHaveBeenCalled();
  });

  it('notifies while away and clicking the notification focuses the original page', () => {
    permission = 'granted';
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => undefined);
    noticeGenerationFinished('completed');
    expect(created).toHaveLength(0);
    hidden = true;
    noticeGenerationFinished('completed');
    expect(created[0].title).toBe('图片已生成');
    expect(created[0].options).toMatchObject({ tag: 'ai-draw-generation-finished', icon: '/brand/tuhui-icon.png' });
    created[0].onclick?.();
    expect(focus).toHaveBeenCalledOnce();
    expect(created[0].close).toHaveBeenCalledOnce();
    noticeGenerationFinished('failed');
    expect(created[1].title).toBe('有图片生成失败');
    expect(created[1].options.tag).toBe(created[0].options.tag);
  });

  it('notifies when another application has focus and clears the badge on return', () => {
    permission = 'granted';
    focused = false;
    noticeGenerationFinished('completed');
    expect(created).toHaveLength(1);
    expect(document.title).toBe('(1) 新结果 · 图绘');
    focused = true;
    window.dispatchEvent(new Event('focus'));
    expect(document.title).toBe('图绘');
  });

  it('keeps the title reminder if the browser rejects desktop notifications', () => {
    vi.stubGlobal('Notification', class {
      static permission = 'granted';
      constructor() { throw new Error('Desktop notifications unavailable'); }
    });
    hidden = true;
    expect(() => noticeGenerationFinished('completed')).not.toThrow();
    expect(document.title).toBe('(1) 新结果 · 图绘');
  });

  it('does not show a nonfunctional switch when notifications are unsupported', () => {
    vi.stubGlobal('Notification', undefined);
    render(<CompletionNoticeButton />);
    expect(screen.queryByRole('button')).toBeNull();
    hidden = true;
    expect(() => noticeGenerationFinished('completed')).not.toThrow();
  });

  it('keeps the switch usable when saving its preference fails', async () => {
    permission = 'granted';
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError'); });
    render(<CompletionNoticeButton />);
    fireEvent.click(screen.getByRole('button', { name: '关闭生图完成通知' }));
    hidden = true;
    noticeGenerationFinished('completed');
    expect(created).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '开启生图完成通知' }));
    await screen.findByRole('button', { name: '关闭生图完成通知' });
    noticeGenerationFinished('completed');
    expect(created).toHaveLength(1);
  });

  it('updates when notification permission changes in browser settings', () => {
    render(<CompletionNoticeButton />);
    permission = 'denied';
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(screen.getByRole('button', { name: '生图完成通知已被浏览器阻止' })).toBeInTheDocument();
  });
});
