import type { BackendModule } from '../../core/modules/registry';
import { networkRouter } from '../../routes/network';

export const manifest: BackendModule = {
  id: 'network',
  mounts: [
    { path: '/api/network', createRouter: () => networkRouter, security: 'router-owned' },
  ],
};
