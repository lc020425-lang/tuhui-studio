import { createBackendModuleRegistry } from './core/modules/registry';
import { manifest as auth } from './modules/auth/manifest';
import { manifest as generation } from './modules/generation/manifest';
import { manifest as video } from './modules/video/manifest';
import { manifest as tasks } from './modules/tasks/manifest';
import { manifest as gallery } from './modules/gallery/manifest';
import { manifest as admin } from './modules/admin/manifest';
import { manifest as config } from './modules/config/manifest';
import { manifest as network } from './modules/network/manifest';
import { manifest as prompt } from './modules/prompt/manifest';
import { manifest as promptLibrary } from './modules/prompt-library/manifest';
import { manifest as platforms } from './modules/platforms/manifest';
import { manifest as suitePacks } from './modules/suite-packs/manifest';
import { manifest as feedback } from './modules/feedback/manifest';
import { manifest as agent } from './modules/agent/manifest';
import { manifest as companion } from './modules/companion/manifest';
import { manifest as skills } from './modules/skills/manifest';
import { manifest as modelDesign } from './modules/model-design/manifest';
import { manifest as geminiStudio } from './modules/gemini-studio/manifest';

// Preserve the historical mount order, including admin before admin/skills.
// Ordinary modules cannot register recovery, maintenance, media or terminal handlers.
export const backendModules = createBackendModuleRegistry([
  auth, generation, video, tasks, gallery, admin, config, network, prompt,
  promptLibrary, platforms, suitePacks, feedback, agent, companion, skills, modelDesign, geminiStudio,
], {
  reservedPaths: [
    '/api/admin/updates', '/api/internal', '/api/maintenance-status',
    '/api/chat-attachments', '/api/health', '/api/runtime-status',
  ],
  allowedNestedMounts: [{ parent: '/api/admin', child: '/api/admin/skills' }],
});
