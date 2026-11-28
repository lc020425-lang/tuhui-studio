import { Gem } from 'lucide-react';
import type { FeatureManifest } from '../../core/modules/registry';

export const manifest: FeatureManifest = {
  id: 'gemini-studio',
  path: '/gemini-studio',
  title: 'Gemini 创意工坊',
  access: { session: 'user', permission: 'canUseWorkspace' },
  layout: 'application',
  load: () => import('../../pages/GeminiStudioPage').then(module => ({ default: module.GeminiStudioPage })),
  nav: { icon: Gem, group: 'core', order: 12 },
};
