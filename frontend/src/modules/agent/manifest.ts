import { Bot } from 'lucide-react';
import type { FeatureManifest } from '../../core/modules/registry';

export const manifest: FeatureManifest = {
  id: 'agent', path: '/agent', title: 'AI 助手',
  access: { session: 'user', permission: 'canUseWorkspace' },
  layout: 'application',
  load: () => import('../../pages/AgentPage').then(module => ({ default: module.AgentPage })),
  nav: { icon: Bot, group: 'tools', order: 20, mobileOrder: 20 },
};
