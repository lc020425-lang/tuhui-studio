import { Film } from 'lucide-react';
import type { FeatureManifest } from '../../core/modules/registry';

export const manifest: FeatureManifest = {
  id: 'video', path: '/video', title: 'AI 视频',
  access: { session: 'user', permission: 'canUseWorkspace' },
  layout: 'application',
  load: () => import('../../pages/VideoPage').then(module => ({ default: module.VideoPage })),
  nav: { icon: Film, group: 'tools', order: 40, mobileOrder: 40 },
};
