import type { BackendModule } from '../../core/modules/registry';
import { promptRouter } from '../../routes/prompt';

export const manifest: BackendModule = {
  id: 'prompt',
  mounts: [
    { path: '/api/prompt', createRouter: () => promptRouter, security: 'router-owned' },
  ],
  bodyPolicies: [
    { path: '/api/prompt/img2img', session: 'user', jsonLimit: '16mb' },
    { path: '/api/prompt/product-understanding', session: 'user', jsonLimit: '16mb' },
    { path: '/api/prompt/product-suite', session: 'user', jsonLimit: '40mb' },
  ],
};
