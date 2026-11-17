import type { BackendModule } from '../../core/modules/registry';
import { configRouter } from './router';

export const manifest: BackendModule = {
  id: 'config',
  mounts: [
    { path: '/api/config', createRouter: () => configRouter, security: 'router-owned' },
  ],
};
