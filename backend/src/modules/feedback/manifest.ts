import type { BackendModule } from '../../core/modules/registry';
import { feedbackRouter } from '../../routes/feedback';

export const manifest: BackendModule = {
  id: 'feedback',
  mounts: [
    { path: '/api/feedback', createRouter: () => feedbackRouter, security: 'router-owned' },
  ],
};
