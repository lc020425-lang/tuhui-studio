/** Bounded per-connection event invalidation. This is NOT history pagination:
 * it bounds repeated refresh/ownership probes while preserving latest state.
 */
export class SessionRefreshGate {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;
  private dirty = false;
  private closed = false;
  constructor(private readonly refresh: () => Promise<void>, private readonly intervalMs = 500, private readonly onError: (error: unknown) => void = () => undefined) {
    if (!Number.isFinite(intervalMs) || intervalMs < 1) throw new Error('Invalid refresh interval');
  }
  notify(): void {
    if (this.closed) return;
    this.dirty = true;
    if (this.timer || this.running) return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, this.intervalMs);
  }
  private async flush(): Promise<void> {
    if (this.closed || this.running || !this.dirty) return;
    this.running = true; this.dirty = false;
    try { await this.refresh(); }
    catch (error) { this.onError(error); }
    finally {
      this.running = false;
      if (this.dirty && !this.closed) this.notify();
    }
  }
  close(): void { this.closed = true; this.dirty = false; if (this.timer) clearTimeout(this.timer); this.timer = undefined; }
}
