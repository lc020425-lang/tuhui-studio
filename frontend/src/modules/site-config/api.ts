import { apiClient as api } from '../../core/http/client';

export const getPublicSiteConfig = () =>
  api.get('/config/site', { timeout: 10_000 }).then(r => r.data as Record<string, string>);

export const getSiteConfig = () =>
  api.get('/admin/site-config').then(r => r.data as Record<string, string>);

export const updateSiteConfig = (data: Record<string, string>) =>
  api.put('/admin/site-config', data).then(r => r.data);
