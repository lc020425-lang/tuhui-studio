import { HttpError } from '../utils/httpError';

/** Only this locally-created error proves the work callback was never entered. */
export class AiAdmissionError extends HttpError {
  constructor(readonly reason: 'full' | 'timeout' | 'cancelled') {
    super(reason === 'cancelled' ? 499 : 503, reason === 'cancelled' ? '等待中的请求已取消'
      : reason === 'full' ? '服务等待队列已满，请稍后重试' : '等待执行超时，请稍后重试');
  }
}
type Waiter = { grant: () => void; reject: (error: Error) => void; cleanup: () => void };
export class BoundedAiPool {
  private active = 0;
  private waiting: Waiter[] = [];
  constructor(private limit: number, private readonly maxWaiting = 100, private readonly waitMs = 30_000) {
    if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(maxWaiting) || maxWaiting < 0 || !Number.isFinite(waitMs) || waitMs <= 0) throw new Error('Invalid AI pool bounds');
  }
  status() { return { active: this.active, limit: this.limit, queued: this.waiting.length }; }
  setLimit(value: number) {
    if (!Number.isInteger(value) || value < 1) throw new Error('Invalid AI concurrency limit');
    this.limit = value; this.pump();
  }
  private pump() {
    while (this.active < this.limit && this.waiting.length) {
      const next = this.waiting.shift()!; next.cleanup(); this.active++; next.grant();
    }
  }
  private async acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new AiAdmissionError('cancelled');
    if (this.active < this.limit && !this.waiting.length) { this.active++; return; }
    if (this.waiting.length >= this.maxWaiting) throw new AiAdmissionError('full');
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const cancel = (reason: 'timeout' | 'cancelled') => {
        const index = this.waiting.indexOf(waiter);
        if (index < 0) return; // already granted; run() checks abort before invoking work
        this.waiting.splice(index, 1); waiter.cleanup(); reject(new AiAdmissionError(reason));
      };
      const aborted = () => cancel('cancelled');
      const waiter: Waiter = { grant: resolve, reject, cleanup: () => {
        clearTimeout(timer); signal?.removeEventListener('abort', aborted);
      } };
      this.waiting.push(waiter);
      timer = setTimeout(() => cancel('timeout'), this.waitMs);
      signal?.addEventListener('abort', aborted, { once: true });
      if (signal?.aborted) aborted();
    });
  }
  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      if (signal?.aborted) throw new AiAdmissionError('cancelled');
      return await work();
    } finally {
      // Cancellation of a running callback NEVER frees its slot before it settles.
      this.active--; this.pump();
    }
  }
}
