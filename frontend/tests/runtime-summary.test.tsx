import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { getRuntimeStatus } from '../src/api';
import { RuntimeStatusSummary } from '../src/components/studio-shell/RuntimeStatusSummary';
vi.mock('../src/api', () => ({ getRuntimeStatus: vi.fn() }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

describe('authenticated runtime summary does not turn missing information into zero', () => {
  it('shows an explicit unknown state until a response is available', () => {
    vi.mocked(getRuntimeStatus).mockReturnValue(new Promise(() => {}));
    render(<RuntimeStatusSummary />);
    expect(screen.getByRole('button',{name:'任务状态'})).toHaveTextContent('状态未知');
  });
  it('labels legacy process counters as requests and changes to unknown after a failed poll', async () => {
    vi.useFakeTimers();
    vi.mocked(getRuntimeStatus).mockResolvedValueOnce({ active: 2, queued: 3, limit: 4 }).mockRejectedValue(new Error('offline fixture'));
    render(<RuntimeStatusSummary />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('button',{name:'任务状态'})).toHaveTextContent('模型请求 2');
    expect(screen.getByRole('button',{name:'任务状态'})).toHaveTextContent('排队 3');
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(screen.getByRole('button',{name:'任务状态'})).toHaveTextContent('状态未知');
    expect(screen.getByRole('button',{name:'任务状态'})).not.toHaveTextContent('排队 0');
  });
 it('distinguishes durable image children from legacy requests without double-counting them',async()=>{
  vi.mocked(getRuntimeStatus).mockResolvedValue({active:1,limit:4,queued:0,images:{generating:2,queued:3,saving:1,unknown:0,mine:2,updatedAt:'2026-09-06T00:00:00Z'}});
  render(<RuntimeStatusSummary/>);await act(async()=>{await Promise.resolve();});expect(screen.getByRole('button',{name:'任务状态'})).toHaveTextContent('试样 2');expect(screen.getByRole('button',{name:'任务状态'})).toHaveTextContent('兼容请求 1');
 });

});
