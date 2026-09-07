import { beginMaintenance, isMaintenanceActive, trackMaintenanceWork } from '../services/maintenance';

type Workers = { stop(): Promise<void> } | null;
/** A startup hold must not even run queue recovery (the existing host recovers in start()).
 * Start once after release of the hold, count recovery as drain work, and never retry an
 * uncertain partially started worker. Failure leaves maintenance on for explicit recovery.
 */
export async function startMaintenanceAwareWorkers(start: () => Promise<Workers>, onFailure: () => void) {
  let stopped = false;
  let attempted = false;
  let workers: Workers = null;
  let pending: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  function attempt(): Promise<void> | undefined {
    if (stopped || attempted || isMaintenanceActive()) return pending;
    attempted = true;
    if (timer) clearInterval(timer);
    pending = trackMaintenanceWork(async () => {
      try { workers = await start(); }
      catch (error) { beginMaintenance(); throw error; }
    });
    return pending;
  }
  await attempt();
  if (!attempted) {
    timer = setInterval(() => { void attempt()?.catch(onFailure); }, 1000);
    timer.unref();
  }
  return { stop: async () => {
    stopped = true;
    if (timer) clearInterval(timer);
    await pending?.catch(() => undefined);
    await workers?.stop();
  } };
}
