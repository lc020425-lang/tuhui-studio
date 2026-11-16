import { ChannelSnapshotVault, type ChannelSnapshot } from './channelSnapshot';
import { dispatchPaidRequest, type DispatchStore, type SubmissionEvidence } from './paidDispatch';
export interface PinnedImageTask {
  taskId: string;
  requestHash: string;
  channelRevision: string;
}
/** Submission-side preparation: persist the returned revision atomically with
 * the generation task + quota reservation. Calling this alone does not send or
 * reserve any generation work. Unreferenced encrypted snapshots need later GC. */
export async function pinImageChannel(taskId: string, requestHash: string, channel: ChannelSnapshot, vault: ChannelSnapshotVault): Promise<PinnedImageTask> {
  if (!taskId || !/^[a-f0-9]{64}$/.test(requestHash)) throw new Error('Invalid task pin identity');
  return { taskId, requestHash, channelRevision: await vault.capture(channel) };
}
/** Worker-side coordinator. It takes NO mutable current provider config and has
 * NO quota-refund/requeue capability. This API intentionally forbids a fallback
 * to a newly edited provider when the pinned snapshot fails to resolve.
 * The caller owns result archival and review UI; it must not replay generation
 * when result persistence fails after this function returns or throws.
 */
export async function dispatchPinnedImage<T>(options: {
  task: PinnedImageTask;
  vault: ChannelSnapshotVault;
  dispatchStore: DispatchStore;
  adapter: (channel: ChannelSnapshot, requestId: string) => Promise<T>;
  classifyFailure: (error: unknown) => SubmissionEvidence;
}): Promise<T> {
  const {task,vault} = options;
  // Resolve before creating the intent so invalid/revoked configuration cannot
  // consume a send. Check again after claim to catch revocation during DB I/O.
  await vault.resolve(task.channelRevision);
  return dispatchPaidRequest({
    identity: task,
    store: options.dispatchStore,
    send: async requestId => options.adapter(await vault.resolve(task.channelRevision), requestId),
    classifyFailure: options.classifyFailure,
  });
}
