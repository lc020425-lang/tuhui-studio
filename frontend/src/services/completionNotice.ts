const ENABLED_KEY = 'ai-draw-completion-notice-enabled';
let enabledOverride: boolean | undefined;
// In-memory only: restoring historical results must never re-arm their notifications.
const submittedRequests = new Map<string, boolean>();

export function trackGenerationRequest(userId: string, idempotencyKey: string): void {
  const key = `${userId}:${idempotencyKey}`;
  if (!submittedRequests.has(key)) submittedRequests.set(key, false);
}

export function clearGenerationNoticeRequests(): void {
  submittedRequests.clear();
}

let unseen = 0;
let baseTitle = '';

function restoreTitle() {
  if (document.hidden || !document.hasFocus()) return;
  document.removeEventListener('visibilitychange', restoreTitle);
  window.removeEventListener('focus', restoreTitle);
  if (unseen) document.title = baseTitle;
  unseen = 0;
}

export function completionNoticePermission(): NotificationPermission | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

export function completionNoticesEnabled(): boolean {
  if (enabledOverride !== undefined) return enabledOverride;
  try { return localStorage.getItem(ENABLED_KEY) !== '0'; } catch { return true; }
}

export function setCompletionNoticesEnabled(enabled: boolean): void {
  enabledOverride = enabled;
  try { localStorage.setItem(ENABLED_KEY, enabled ? '1' : '0'); } catch { /* The toggle still works for this page. */ }
}

/** Called only by the notification button, so the browser prompt follows an explicit user gesture. */
export async function requestCompletionNotices(): Promise<NotificationPermission | 'unsupported'> {
  let permission = completionNoticePermission();
  if (permission === 'default') {
    try { permission = await Notification.requestPermission(); } catch { return completionNoticePermission(); }
  }
  if (permission === 'granted') setCompletionNoticesEnabled(true);
  return permission;
}

/** Tells a user who switched away that a result is ready: a title badge, plus a desktop notification if allowed. */
export function noticeGenerationFinished(outcome: 'completed' | 'failed', userId: string, idempotencyKey?: string): void {
  if (!idempotencyKey) return;
  const key = `${userId}:${idempotencyKey}`;
  if (submittedRequests.get(key) !== false) return;
  // Consume the completion even while focused or disabled, so it cannot be replayed later.
  submittedRequests.set(key, true);
  if (typeof document === 'undefined' || (!document.hidden && document.hasFocus())) return;
  if (!unseen) {
    baseTitle = document.title;
    document.addEventListener('visibilitychange', restoreTitle);
    window.addEventListener('focus', restoreTitle);
  }
  unseen += 1;
  document.title = `(${unseen}) 新结果 · ${baseTitle}`;
  if (!completionNoticesEnabled() || completionNoticePermission() !== 'granted') return;
  try {
    // One shared tag: a batch replaces its previous notification instead of stacking.
    const notification = new Notification(outcome === 'completed' ? '图片已生成' : '有图片生成失败', {
      body: '点击返回页面查看结果',
      icon: '/brand/tuhui-icon.png',
      tag: 'ai-draw-generation-finished',
    });
    notification.onclick = () => { window.focus(); notification.close(); };
  } catch {
    // Some browsers only allow notifications from a service worker; the title badge still shows.
  }
}
