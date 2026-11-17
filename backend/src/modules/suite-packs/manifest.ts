import type { BackendModule } from '../../core/modules/registry';
import { suitePackRouter } from '../../routes/suitePacks';

export const manifest: BackendModule = {
  id: 'suite-packs',
  mounts: [
    { path: '/api/suite-packs', createRouter: () => suitePackRouter, security: 'router-owned' },
  ],
};
