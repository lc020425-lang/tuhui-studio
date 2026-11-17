import type { BackendModule } from '../../core/modules/registry';
import { promptLibraryRouter } from '../../routes/promptLibrary';

export const manifest: BackendModule = {
  id: 'prompt-library',
  mounts: [
    { path: '/api/prompt-library', createRouter: () => promptLibraryRouter, security: 'router-owned' },
  ],
};
