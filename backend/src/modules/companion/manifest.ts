import type { BackendModule } from '../../core/modules/registry';
import { companionRouter } from '../../routes/companion';

export const manifest: BackendModule = {
  id: 'companion',
  mounts: [
    { path: '/api/companion', createRouter: () => companionRouter, security: 'router-owned' },
  ],
};
