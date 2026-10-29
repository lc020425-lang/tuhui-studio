/**
 * Delay before the next status poll. Consecutive failures back off exponentially up to maxMs.
 * A hidden tab polls less often because nobody is watching it; returning to the tab polls at
 * once through each page's own visibility handler.
 */
export function nextPollDelay({
  failures,
  visibleMs,
  hiddenMs,
  maxMs = 30_000,
}: {
  failures: number;
  visibleMs: number;
  hiddenMs: number;
  maxMs?: number;
}): number {
  if (failures > 0) return Math.min(maxMs, visibleMs * 2 ** Math.min(failures, 4));
  return document.hidden ? hiddenMs : visibleMs;
}
