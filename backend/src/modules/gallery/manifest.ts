import type { BackendModule } from '../../core/modules/registry';
import { galleryRouter } from './router';

export const manifest: BackendModule = {
  id: 'gallery',
  mounts: [
    { path: '/api/gallery', createRouter: () => galleryRouter, security: 'router-owned' },
  ],
};
