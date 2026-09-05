import 'dotenv/config';
import { prisma } from '../utils/prisma';
import { assertProductionAdminSecurity, seedAdmin } from '../utils/seed';

async function main(): Promise<void> {
  await prisma.$connect();
  await seedAdmin();
  await assertProductionAdminSecurity();
}

main()
  .then(() => {
    process.exitCode = 0;
  })
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
