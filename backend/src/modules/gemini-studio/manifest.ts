import type { BackendModule } from '../../core/modules/registry';
import { geminiStudioRouter } from './router';

export const manifest: BackendModule = {
  id: 'gemini-studio',
  mounts: [
    { path: '/api/gemini-studio', createRouter: () => geminiStudioRouter, security: 'router-owned' },
  ],
  bodyPolicies: [
    { path: '/api/gemini-studio/references', session: 'user', jsonLimit: '16mb' },
    { path: '/api/gemini-studio/sessions', session: 'user', jsonLimit: '32mb' },
  ],
};
