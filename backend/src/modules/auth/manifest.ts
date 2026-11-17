import type { BackendModule } from '../../core/modules/registry';
import { authRouter } from '../../routes/auth';
import { userAuthRouter } from '../../routes/userAuth';

export const manifest: BackendModule = {
  id: 'auth',
  mounts: [
    { path: '/api/auth', createRouter: () => authRouter, security: 'router-owned' },
    { path: '/api/user-auth', createRouter: () => userAuthRouter, security: 'router-owned' },
  ],
};
