import type { BackendModule } from '../../core/modules/registry';
import { skillsRouter, adminSkillsRouter } from '../../routes/skills';

export const manifest: BackendModule = {
  id: 'skills',
  mounts: [
    { path: '/api/skills', createRouter: () => skillsRouter, security: 'router-owned' },
    { path: '/api/admin/skills', createRouter: () => adminSkillsRouter, security: 'router-owned' },
  ],
  bodyPolicies: [
    { path: '/api/admin/skills', session: 'admin', jsonLimit: '4mb' },
  ],
};
