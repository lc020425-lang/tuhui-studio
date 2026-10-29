import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRuntimeStatus } from '../src/hooks/useRuntimeStatus';
import { useUserStore } from '../src/store';
import type { RuntimeStatus } from '../src/api';

const api = vi.hoisted(() => ({ getRuntimeStatus: vi.fn() }));
vi.mock('../src/api', () => api);
const idle: RuntimeStatus = { active: 0, limit: 20, queued: 0, images: { active: 0, queued: 0 } };
let visibility: DocumentVisibilityState;
function Consumer({ id = 'status' }: { id?: string }) {
  const status = useRuntimeStatus();
  return <output data-testid={id}>{status ? status.active : 'unknown'}</output>;
}
async function settle() { await act(async () => { await Promise.resolve(); }); }
async function advance(milliseconds: number) { await act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); }); }

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  api.getRuntimeStatus.mockReset().mockResolvedValue(idle);
  useUserStore.setState({ token: 'first-token' });
});
afterEach(() => {
  cleanup();
  useUserStore.setState({ token: null });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('runtime status polling', () => {
  it('shares one request and timer between consumers', async () => {
    render(<><Consumer id="one" /><Consumer id="two" /></>);
    await settle();
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('one')).toHaveTextContent('0');
    expect(screen.getByTestId('two')).toHaveTextContent('0');
    await advance(10_000);
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(2);
  });

  it('polls idle services every ten seconds instead of every two seconds', async () => {
    render(<Consumer />);
    await settle();
    await advance(9_999);
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(2);
  });

  it('keeps busy queues responsive and slows down when they become idle', async () => {
    api.getRuntimeStatus.mockResolvedValueOnce({ ...idle, active: 1, images: { active: 1, queued: 0 } });
    render(<Consumer />);
    await settle();
    await advance(2_000);
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(2);
    await advance(9_999);
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(3);
  });

  it('does not start polling in a hidden tab and refreshes immediately on return', async () => {
    visibility = 'hidden';
    render(<Consumer />);
    await settle();
    expect(api.getRuntimeStatus).not.toHaveBeenCalled();
    visibility = 'visible';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('status')).toHaveTextContent('0');
  });

  it('stops polling while hidden and refreshes on visibility and network recovery', async () => {
    render(<Consumer />);
    await settle();
    visibility = 'hidden';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await advance(60_000);
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(1);
    visibility = 'visible';
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(2);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(3);
  });

  it('backs off failed requests and still recovers when the service returns', async () => {
    api.getRuntimeStatus.mockRejectedValueOnce(new Error('offline'));
    render(<Consumer />);
    await settle();
    expect(screen.getByTestId('status')).toHaveTextContent('unknown');
    await advance(14_999);
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('status')).toHaveTextContent('0');
  });

  it('ignores late responses after an account switch', async () => {
    let finishFirst!: (status: RuntimeStatus) => void;
    api.getRuntimeStatus.mockImplementationOnce(() => new Promise<RuntimeStatus>(resolve => { finishFirst = resolve; }));
    api.getRuntimeStatus.mockResolvedValue({ ...idle, active: 3 });
    render(<Consumer />);
    await settle();
    await act(async () => { useUserStore.setState({ token: 'second-token' }); });
    expect(screen.getByTestId('status')).toHaveTextContent('3');
    await act(async () => { finishFirst({ ...idle, active: 9 }); });
    expect(screen.getByTestId('status')).toHaveTextContent('3');
  });

  it('cancels pending work when its last consumer unmounts', async () => {
    api.getRuntimeStatus.mockImplementation(() => new Promise(() => {}));
    const view = render(<Consumer />);
    const signal = api.getRuntimeStatus.mock.calls[0][0];
    expect(signal).toBeInstanceOf(AbortSignal);
    view.unmount();
    expect(signal.aborted).toBe(true);
    await advance(60_000);
    expect(api.getRuntimeStatus).toHaveBeenCalledTimes(1);
  });
});
