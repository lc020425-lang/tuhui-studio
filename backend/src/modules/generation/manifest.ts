import type { BackendModule } from '../../core/modules/registry';
import { generateRouter } from '../../routes/generate';

export const manifest: BackendModule = {
  id: 'generation',
  mounts: [
    { path: '/api/generate', createRouter: () => generateRouter, security: 'router-owned' },
  ],
  bodyPolicies: [
    { path: '/api/generate', session: 'user', jsonLimit: '24mb' },
  ],
};
