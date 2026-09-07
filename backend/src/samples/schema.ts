import type {PrismaClient} from '@prisma/client';
export async function samplesSchemaReady(db:Pick<PrismaClient,'$queryRaw'>){const rows=await db.$queryRaw<Array<{name:string}>>`SELECT name FROM sqlite_master WHERE type='table' AND name IN ('ImageJob','ImageJobStoredResult','CreationSampleChoice','CreationSampleCursor')`;return rows.length===4;}
