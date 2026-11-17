import type { BackendModule } from '../../core/modules/registry';
import { adminRouter } from './router';

export const manifest: BackendModule = {
  id: 'admin',
  mounts: [
    { path: '/api/admin', createRouter: () => adminRouter, security: 'router-owned' },
  ],
  bodyPolicies: [
    { path: '/api/admin/product-suite-presets', session: 'admin', jsonLimit: '32mb' },
  ],
};
