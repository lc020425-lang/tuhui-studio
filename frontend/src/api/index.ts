/** Legacy compatibility surface. New features import their owning module, never this barrel. */
export { apiClient } from '../core/http/client';
export * from '../modules/auth/api';
export * from '../core/status/api';
export * from '../modules/platforms/api';
export * from '../modules/suite-packs/api';
export * from '../modules/workspace/api';
export * from '../modules/gallery/api';
export * from '../modules/catalog/api';
export * from '../modules/video/api';
export * from '../modules/monitor/api';
export * from '../modules/provider-config/api';
export * from '../modules/admin/api';
export * from '../modules/prompt-library/api';
export * from '../modules/site-config/api';
export * from '../modules/feedback/api';
export * from '../modules/suite-presets/api';
export * from '../modules/prompt/api';
export * from '../modules/skills/api';
