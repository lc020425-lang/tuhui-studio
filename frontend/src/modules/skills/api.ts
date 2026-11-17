import { apiClient as api } from '../../core/http/client';
import type { ImageAspectRatio } from '../workspace/contracts';

export type SkillWorkspace = 'agent' | 'workspace' | 'canvas' | 'video' | 'suite';
export const SKILL_WORKSPACE_LABELS: Record<SkillWorkspace, string> = {
  agent: '创作 Agent', workspace: '对话生图', canvas: '画布', video: 'AI 视频', suite: '电商套图',
};

export interface SkillDefaultConfig {
  ratio?: ImageAspectRatio;
  quality?: 'low' | 'medium' | 'high' | 'standard' | 'hd';
  count?: number;
}

export interface AgentSkillSummary {
  id: string;
  name: string;
  description: string;
  keywords: string[];
  workspaces: SkillWorkspace[];
  action: 'generate' | 'edit';
  requiresReference: boolean;
  defaultConfig: SkillDefaultConfig;
  promptSuffix: string;
}

export interface AgentSkill extends AgentSkillSummary {
  plannerSummary: string;
  instructions: string;
  enabled: boolean;
  analysisFocus: string[];
  taskPlan: string[];
  qualityRules: string[];
  source: 'builtin' | 'custom' | 'json' | 'github';
  sourceUrl: string;
  sourceRepository: string;
  sourcePath: string;
  sourceCommit: string;
  sourceContentHash: string;
  license: string;
  sortOrder: number;
  updatedAt?: string;
}

export interface AdminSkillsView {
  skills: AgentSkill[];
  builtinIds: string[];
  workspaces: SkillWorkspace[];
  imported?: number;
}

export interface SkillImportPreview {
  repository: string;
  ref: string;
  candidates: Array<{ path: string; name: string }>;
  draft?: AgentSkill;
  refined?: boolean;
  refineError?: string;
}

export const getAgentSkills = (workspace: SkillWorkspace = 'workspace') =>
  api.get<{ skills: AgentSkillSummary[] }>('/skills', { params: { workspace } }).then(r => r.data.skills);

export const getAdminSkills = () =>
  api.get<AdminSkillsView>('/admin/skills').then(r => r.data);

export const createAdminSkill = (skill: Partial<AgentSkill>) =>
  api.post<AdminSkillsView>('/admin/skills', skill).then(r => r.data);

export const updateAdminSkill = (id: string, skill: Partial<AgentSkill>) =>
  api.put<AdminSkillsView>(`/admin/skills/${encodeURIComponent(id)}`, skill).then(r => r.data);

export const setAdminSkillEnabled = (id: string, enabled: boolean) =>
  api.patch<AdminSkillsView>(`/admin/skills/${encodeURIComponent(id)}`, { enabled }).then(r => r.data);

export const deleteAdminSkill = (id: string) =>
  api.delete<AdminSkillsView>(`/admin/skills/${encodeURIComponent(id)}`).then(r => r.data);

export const resetAdminSkill = (id: string) =>
  api.post<AdminSkillsView>(`/admin/skills/${encodeURIComponent(id)}/reset`).then(r => r.data);

export const reorderAdminSkills = (ids: string[]) =>
  api.put<AdminSkillsView>('/admin/skills/order', { ids }).then(r => r.data);

export const downloadAdminSkills = (id?: string) =>
  api.get<Blob>(id
    ? `/admin/skills/${encodeURIComponent(id)}/download`
    : '/admin/skills/download', { responseType: 'blob' }).then(r => r.data);

export const importAdminSkillsFile = (content: unknown) =>
  api.post<AdminSkillsView>('/admin/skills/import', Array.isArray(content) ? { skills: content } : content, { timeout: 60_000 }).then(r => r.data);

export const importAdminSkillFromUrl = (url: string) =>
  api.post<AdminSkillsView>('/admin/skills/import-url', { url }, { timeout: 60_000 }).then(r => r.data);

export const previewGitHubSkill = (data: { url: string; path?: string; refine?: boolean }) =>
  api.post<SkillImportPreview>('/admin/skills/github/preview', data, { timeout: 180_000 }).then(r => r.data);
