import { afterEach, describe, expect, it } from 'vitest';
import { nextPollDelay } from '../src/utils/pollDelay';

const timing = { visibleMs: 2_000, hiddenMs: 5_000 };

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
}

describe('nextPollDelay', () => {
  afterEach(() => {
    // Drop the instance override so later tests see the environment's document.hidden again.
    delete (document as { hidden?: boolean }).hidden;
  });

  it('polls at the visible interval while the page is in front', () => {
    setHidden(false);
    expect(nextPollDelay({ failures: 0, ...timing })).toBe(2_000);
  });

  it('polls less often while the tab is hidden', () => {
    setHidden(true);
    expect(nextPollDelay({ failures: 0, ...timing })).toBe(5_000);
  });

  it('doubles the delay for each consecutive failure and caps it', () => {
    setHidden(false);
    expect(nextPollDelay({ failures: 1, ...timing })).toBe(4_000);
    expect(nextPollDelay({ failures: 2, ...timing })).toBe(8_000);
    expect(nextPollDelay({ failures: 4, ...timing })).toBe(30_000);
    expect(nextPollDelay({ failures: 20, ...timing })).toBe(30_000);
  });

  it('backs off from the visible interval even when the tab is hidden', () => {
    setHidden(true);
    expect(nextPollDelay({ failures: 1, ...timing })).toBe(4_000);
  });
});
