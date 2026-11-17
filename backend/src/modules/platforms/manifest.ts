import type { BackendModule } from '../../core/modules/registry';
import { createCommercePlatformsRouter } from '../../routes/commercePlatforms';
import { createPlatformRepository } from '../../services/platformRepository';
import { prisma } from '../../utils/prisma';

export const manifest: BackendModule = {
  id: 'platforms',
  mounts: [
    { path: '/api/platforms', createRouter: () => createCommercePlatformsRouter(createPlatformRepository(prisma)), security: 'router-owned' },
  ],
};
