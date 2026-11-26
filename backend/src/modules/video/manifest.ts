import type { BackendModule } from '../../core/modules/registry';
import { videoRouter } from './router';

export const manifest: BackendModule = {
  id: 'video',
  mounts: [
    { path: '/api/videos', createRouter: () => videoRouter, security: 'router-owned' },
  ],
  bodyPolicies: [
    { path: '/api/videos/images', session: 'user', jsonLimit: '8mb' },
    { path: '/api/videos/source-video', session: 'user', jsonLimit: '40mb' },
  ],
};
