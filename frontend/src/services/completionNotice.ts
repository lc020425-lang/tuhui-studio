const PERMISSION_ASKED_KEY = 'ai-draw-completion-notice-asked';

let unseen = 0;
let baseTitle = '';

function restoreTitle() {
  if (document.hidden) return;
  document.removeEventListener('visibilitychange', restoreTitle);
  if (unseen) document.title = baseTitle;
  unseen = 0;
}

/** Asks once, from the generate click, whether finished images may raise a desktop notification. */
export function requestCompletionNotices(): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'default') return;
  try {
    if (localStorage.getItem(PERMISSION_ASKED_KEY)) return;
    localStorage.setItem(PERMISSION_ASKED_KEY, '1');
  } catch {
    // Storage may be unavailable; asking again later is harmless.
  }
  void Notification.requestPermission().catch(() => undefined);
}

/** Tells a user who switched away that a result is ready: a title badge, plus a desktop notification if allowed. */
export function noticeGenerationFinished(outcome: 'completed' | 'failed'): void {
  if (typeof document === 'undefined' || !document.hidden) return;
  if (!unseen) {
    baseTitle = document.title;
    document.addEventListener('visibilitychange', restoreTitle);
  }
  unseen += 1;
  document.title = `(${unseen}) 新结果 · ${baseTitle}`;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    // One shared tag: a batch replaces its previous notification instead of stacking.
    new Notification(outcome === 'completed' ? '图片已生成' : '有图片生成失败', {
      body: '回到页面查看结果',
      tag: 'ai-draw-generation-finished',
    });
  } catch {
    // Some browsers only allow notifications from a service worker; the title badge still shows.
  }
}
