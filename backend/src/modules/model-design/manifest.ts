import type { BackendModule } from '../../core/modules/registry';
import { modelDesignRouter } from './router';

export const manifest: BackendModule = {
  id: 'model-design',
  mounts: [
    { path: '/api/model-design', createRouter: () => modelDesignRouter, security: 'router-owned' },
  ],
  bodyPolicies: [
    { path: '/api/model-design/assets', session: 'user', jsonLimit: '24mb' },
  ],
};
