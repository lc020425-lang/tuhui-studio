import type { PrismaClient } from '@prisma/client';
import type { EncryptedChannelSnapshot, SnapshotStore } from './channelSnapshot';

/** No global database import. Enable only after the reviewed migration. */
export class PostgresSnapshotStore implements SnapshotStore {
  constructor(private readonly db: PrismaClient) {}
  async insertIfAbsent(row: EncryptedChannelSnapshot): Promise<EncryptedChannelSnapshot> {
    await this.db.$executeRaw`
      INSERT INTO "GenerationChannelSnapshot" (revision,"keyId",ciphertext)
      VALUES (${row.revision},${row.keyId},${row.ciphertext}) ON CONFLICT (revision) DO NOTHING`;
    const stored = await this.read(row.revision);
    if (!stored || stored.revoked) throw new Error('Pinned channel is missing or revoked');
    return stored;
  }
  async read(revision: string): Promise<(EncryptedChannelSnapshot & {revoked:boolean}) | null> {
    const rows = await this.db.$queryRaw<Array<EncryptedChannelSnapshot & {revoked:boolean}>>`
      SELECT revision,"keyId",ciphertext,("revokedAt" IS NOT NULL) AS revoked
      FROM "GenerationChannelSnapshot" WHERE revision=${revision}`;
    return rows[0] || null;
  }
  /** Revocation is explicit, retained and final. Generic provider edits never
   * mutate or reactivate previously revoked snapshots. */
  async revoke(revision: string): Promise<void> {
    const count = await this.db.$executeRaw`
      UPDATE "GenerationChannelSnapshot" SET "revokedAt"=COALESCE("revokedAt",CURRENT_TIMESTAMP)
      WHERE revision=${revision}`;
    if (count !== 1) throw new Error('Pinned channel does not exist');
  }
}
