import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, vi } from 'vitest';

const unexpectedRequests: string[] = [];
beforeEach(() => {
  unexpectedRequests.length = 0;
  if (typeof XMLHttpRequest === 'undefined') return;
  vi.spyOn(XMLHttpRequest.prototype, 'open').mockImplementation((_method, url) => {
    unexpectedRequests.push(String(url));
    throw new Error('离线测试禁止未 mock 的 XMLHttpRequest');
  });
});
afterEach(() => {
  if (unexpectedRequests.length) throw new Error('测试缺少 HTTP fixture: ' + unexpectedRequests.join(', '));
});

if (typeof window !== 'undefined' && !window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
