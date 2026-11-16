import type { PrismaClient } from '@prisma/client';
import type { DispatchRecord, DispatchStore } from './paidDispatch';

/** Not yet wired to production. Requires reviewed paid-dispatch migration first.
 * Instantiate with the caller's isolated client; never imports the global client.
 */
export class PostgresDispatchStore implements DispatchStore {
  constructor(private readonly db: PrismaClient) {}
  async insertIfAbsent(record: DispatchRecord): Promise<DispatchRecord> {
    await this.db.$executeRaw`
      INSERT INTO "PaidImageDispatch" ("taskId", "requestHash", "channelRevision", "requestId", state, version, "safeToRetry")
      VALUES (${record.taskId}, ${record.requestHash}, ${record.channelRevision}, ${record.requestId}, 'prepared', 0, false)
      ON CONFLICT ("taskId") DO NOTHING`;
    // A separate READ COMMITTED statement sees an insertion that won a concurrent
    // conflict, unlike a same-statement INSERT CTE whose old snapshot can miss it.
    const found = await this.read(record.taskId);
    if (!found) throw new Error('Paid dispatch record disappeared');
    return found;
  }
  async read(taskId: string): Promise<DispatchRecord | null> {
    const rows = await this.db.$queryRaw<DispatchRecord[]>`
      SELECT "taskId", "requestHash", "channelRevision", "requestId", state, version, "safeToRetry"
      FROM "PaidImageDispatch" WHERE "taskId" = ${taskId}`;
    return rows[0] || null;
  }
  async compareAndSet(before: DispatchRecord, after: DispatchRecord): Promise<boolean> {
    if (before.taskId !== after.taskId || before.requestId !== after.requestId
      || before.requestHash !== after.requestHash || before.channelRevision !== after.channelRevision
      || after.version !== before.version + 1) throw new Error('Invalid paid dispatch CAS identity');
    return this.db.$transaction(async tx => {
      // Same parent-row lock used by compensation and manual review: a task
      // cannot be refunded/terminated between the send decision and its commit.
      const task = await tx.$queryRaw<Array<{status:string}>>`SELECT status FROM "GeneratedImage" WHERE id=${before.taskId} FOR UPDATE`;
      if (after.state === 'sending' && !['pending','running'].includes(task[0]?.status)) return false;
      const count = await tx.$executeRaw`
        UPDATE "PaidImageDispatch" SET state=${after.state}, version=${after.version}, "safeToRetry"=${after.safeToRetry}, "updatedAt"=CURRENT_TIMESTAMP
        WHERE "taskId"=${before.taskId} AND version=${before.version} AND state=${before.state}
          AND "requestId"=${before.requestId} AND "requestHash"=${before.requestHash} AND "channelRevision"=${before.channelRevision}`;
      return count === 1;
    });
  }
}
