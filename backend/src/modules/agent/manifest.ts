import type { BackendModule } from '../../core/modules/registry';
import { agentRouter } from '../../routes/agent';

export const manifest: BackendModule = {
  id: 'agent',
  mounts: [
    { path: '/api/agent', createRouter: () => agentRouter, security: 'router-owned' },
  ],
};
