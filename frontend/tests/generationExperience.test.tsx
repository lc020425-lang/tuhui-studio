import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GenerationFlow } from '../src/components/common/GenerationFlow';
import { ProgressiveImage } from '../src/components/common/ProgressiveImage';
import { noticeGenerationFinished as sendGenerationFinished, trackGenerationRequest } from '../src/services/completionNotice';

let noticeRequest = 0;
function noticeGenerationFinished(outcome: 'completed' | 'failed') {
  const key = `fixture-request-${++noticeRequest}`;
  trackGenerationRequest('fixture-user', key);
  sendGenerationFinished(outcome, 'fixture-user', key);
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('expected generation time', () => {
  it('shows a typical duration and admits when a run is slower than usual', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-13T10:00:00Z'));
    const startedAt = Date.now();
    render(<GenerationFlow phase="generate" phaseStartedAt={startedAt} startedAt={startedAt} expectedMs={40_000} />);
    act(() => { vi.advanceTimersByTime(25_000); });
    expect(screen.getByText(/预计约 40s · 已等 25s/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '预计进度' })).toHaveAttribute('aria-valuenow', '63');
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(screen.getByText(/比平时慢一些，仍在生成 · 已等 55s/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '预计进度' })).toHaveAttribute('aria-valuenow', '95');
  });

  it('stays silent without an estimate', () => {
    render(<GenerationFlow phase="request" startedAt={Date.now()} />);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});

describe('thumbnail-first result image', () => {
  let preloads: Array<{ src: string; onload: null | (() => void) }>;
  beforeEach(() => {
    preloads = [];
    vi.stubGlobal('Image', class {
      onload: null | (() => void) = null;
      src = '';
      constructor() { preloads.push(this); }
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the thumbnail at once and swaps in the original after it downloaded', () => {
    const onVisible = vi.fn();
    render(<ProgressiveImage src="/uploads/a.png" placeholder="/uploads/thumbnails/a.webp" alt="结果" onVisible={onVisible} />);
    const image = screen.getByAltText('结果');
    expect(image).toHaveAttribute('src', '/uploads/thumbnails/a.webp');
    fireEvent.load(image);
    expect(onVisible).toHaveBeenCalledTimes(1);
    expect(preloads[0].src).toBe('/uploads/a.png');
    act(() => preloads[0].onload?.());
    expect(screen.getByAltText('结果')).toHaveAttribute('src', '/uploads/a.png');
  });

  it('uses the original directly when no thumbnail exists', () => {
    render(<ProgressiveImage src="/uploads/b.png" alt="结果" />);
    expect(screen.getByAltText('结果')).toHaveAttribute('src', '/uploads/b.png');
    expect(preloads).toHaveLength(0);
  });
});

describe('completion notice for a background tab', () => {
  let hidden = false;
  beforeEach(() => {
    hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    vi.spyOn(document, 'hasFocus').mockImplementation(() => !hidden);
    document.title = 'AI 绘图平台';
  });

  it('counts finished results in the title while away and restores it on return', () => {
    noticeGenerationFinished('completed');
    expect(document.title).toBe('AI 绘图平台');
    hidden = true;
    noticeGenerationFinished('completed');
    noticeGenerationFinished('failed');
    expect(document.title).toBe('(2) 新结果 · AI 绘图平台');
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(document.title).toBe('AI 绘图平台');
  });
});
