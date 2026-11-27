import { createModuleRegistry } from './core/modules/registry';
import { manifest as workspace } from './modules/workspace/manifest';
import { manifest as geminiStudio } from './modules/gemini-studio/manifest';
import { manifest as modelDesign } from './modules/model-design/manifest';
import { manifest as agent } from './modules/agent/manifest';
import { manifest as mask } from './modules/mask/manifest';
import { manifest as video } from './modules/video/manifest';
import { manifest as canvas } from './modules/canvas/manifest';
import { manifest as gallery } from './modules/gallery/manifest';
import { manifest as imageCompress } from './modules/image-compress/manifest';
import { authPages } from './modules/auth/manifest';
import { adminPages } from './modules/admin/manifest';

// Trusted build-time modules only. Legacy redirects and shell guards remain in App.
export const featureRegistry = createModuleRegistry([
  workspace, geminiStudio, modelDesign, agent, mask, video, canvas, imageCompress, gallery, ...authPages, ...adminPages,
], {
  noAccessPath: '/no-access',
  reservedPaths: ['/product-suite', '/admin-embedded', '/admin/login', '/admin'],
});
