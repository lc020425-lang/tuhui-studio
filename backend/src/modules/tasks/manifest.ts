import type { BackendModule } from '../../core/modules/registry';
import { taskRouter } from './task.controller';

export const manifest: BackendModule = {
  id: 'tasks',
  mounts: [
    { path: '/api/tasks', createRouter: () => taskRouter, security: 'router-owned' },
  ],
};
