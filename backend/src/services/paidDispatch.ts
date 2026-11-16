import { randomUUID } from 'node:crypto';

/** Durable dispatch records are separate from user-visible task status. In
 * particular, a failed local HTTP request does NOT prove billable work failed. */
export type DispatchState = 'prepared' | 'sending' | 'accepted' | 'unknown' | 'rejected';
export interface DispatchRecord {
  taskId: string;
  requestHash: string;
  channelRevision: string;
  requestId: string;
  state: DispatchState;
  version: number;
  safeToRetry: boolean;
}
/** All operations must be durable. insertIfAbsent is atomic on taskId; CAS must
 * compare both version and state and commit before returning true. */
export interface DispatchStore {
  insertIfAbsent(record: DispatchRecord): Promise<DispatchRecord>;
  read(taskId: string): Promise<DispatchRecord | null>;
  compareAndSet(before: DispatchRecord, after: DispatchRecord): Promise<boolean>;
}
export interface DispatchIdentity { taskId: string; requestHash: string; channelRevision: string }
export type SubmissionEvidence =
  | { kind: 'accepted' }
  | { kind: 'rejected'; safeToRetry: boolean }
  | { kind: 'unknown' };
export class DispatchHeldError extends Error {
  constructor(readonly taskId: string, readonly reason: 'identity_changed' | 'outcome_unknown' | 'already_accepted' | 'rejected' | 'ownership_lost') {
    super(`Paid dispatch held: ${reason}`);
  }
}
function next(record: DispatchRecord, state: DispatchState, safeToRetry = false): DispatchRecord {
  return { ...record, state, safeToRetry, version: record.version + 1 };
}
function validateIdentity(identity: DispatchIdentity) {
  if (!identity.taskId || !/^[a-f0-9]{64}$/.test(identity.requestHash) || !/^[a-f0-9]{64}$/.test(identity.channelRevision)) {
    throw new Error('Invalid paid dispatch identity');
  }
}
function assertIdentity(record: DispatchRecord, identity: DispatchIdentity) {
  if (record.taskId !== identity.taskId || record.requestHash !== identity.requestHash || record.channelRevision !== identity.channelRevision) {
    throw new DispatchHeldError(identity.taskId, 'identity_changed');
  }
}
/** A conservative classification helper, NOT a general HTTP retry policy.
 * 429/503/502/timeout are ambiguous unless an adapter has validated explicit
 * no-work evidence from the provider. A failed TCP connect is safe only when
 * transport evidence proves no request bytes were submitted.
 */
export function classifyDispatchFailure(evidence: {
  responseStatus?: number;
  requestBytesSent?: boolean;
  transportFailure?: boolean;
  validatedProviderRejection?: boolean;
  providerAllowsRetry?: boolean;
}): SubmissionEvidence {
  if (evidence.transportFailure && evidence.requestBytesSent === false) return { kind: 'rejected', safeToRetry: true };
  if (evidence.validatedProviderRejection === true) return { kind: 'rejected', safeToRetry: evidence.providerAllowsRetry === true };
  return { kind: 'unknown' };
}
/** Reserve once, pin channel identity, and commit intent BEFORE sending.
 * A process death after intent commit is intentionally held rather than replayed.
 * At-most-once dispatch is preferred to silently retrying a potentially paid job.
 * This does not guarantee delivery/exactly-once execution at the provider.
 */
export async function dispatchPaidRequest<T>(options: {
  identity: DispatchIdentity;
  store: DispatchStore;
  send: (requestId: string) => Promise<T>;
  classifyFailure: (error: unknown) => SubmissionEvidence;
}): Promise<T> {
  const { identity, store } = options;
  validateIdentity(identity);
  let record = await store.insertIfAbsent({ ...identity, requestId: randomUUID(), state: 'prepared', version: 0, safeToRetry: false });
  assertIdentity(record, identity);
  if (record.state === 'rejected' && record.safeToRetry) {
    const prepared = next(record, 'prepared');
    if (!await store.compareAndSet(record, prepared)) throw new DispatchHeldError(identity.taskId, 'ownership_lost');
    record = prepared;
  }
  if (record.state !== 'prepared') {
    throw new DispatchHeldError(identity.taskId, record.state === 'accepted' ? 'already_accepted' : record.state === 'rejected' ? 'rejected' : 'outcome_unknown');
  }
  const sending = next(record, 'sending');
  // If commit succeeds but the DB acknowledgement is lost, this throws without
  // sending anything. Recovery sees sending and must reconcile, not re-create.
  if (!await store.compareAndSet(record, sending)) throw new DispatchHeldError(identity.taskId, 'ownership_lost');
  let result: T;
  try {
    result = await options.send(sending.requestId);
  } catch (error) {
    let evidence: SubmissionEvidence = { kind: 'unknown' };
    try { evidence = options.classifyFailure(error); } catch { /* fail closed */ }
    const terminal = evidence.kind === 'rejected'
      ? next(sending, 'rejected', evidence.safeToRetry)
      : next(sending, 'unknown');
    // Losing this acknowledgement is safe: sending and unknown both forbid replay.
    try { await store.compareAndSet(sending, terminal); } catch { /* DB outage; leave sending */ }
    throw error;
  }
  // Do not classify DB persistence failure as a provider failure after send returned.
  if (!await store.compareAndSet(sending, next(sending, 'accepted'))) {
    throw new DispatchHeldError(identity.taskId, 'ownership_lost');
  }
  return result;
}

/** Failure compensation must consult this before refunding a platform slot.
 * A missing journal for a previously attempted legacy task is NOT safe evidence. */
export function canAutomaticallyRefund(record: DispatchRecord | null, legacyAttempts: number): boolean {
  if (!record) return legacyAttempts === 0;
  return record.state === 'prepared' || record.state === 'rejected';
}
