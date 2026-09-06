/** Wire DTOs: see backend/src/skills/types.ts, service.ts and skills-backend.md. */
export const DOCUMENT_FIELDS = [
  'applicability', 'inputRequirements', 'planningMethod', 'productPreservation',
  'generationStrategy', 'refinementStrategy', 'checklist', 'outputStructure',
] as const;
export type DocumentField = typeof DOCUMENT_FIELDS[number];
export type SkillDocument = Record<DocumentField, string[]>;
export interface SkillContent { name: string; description: string; document: SkillDocument }
export interface SkillSnapshot extends SkillContent { id: string; skillId: string; number: number; createdById: string; createdAt: string }
export interface SkillSummary {
  id: string; ownerId: string; createdById: string; name: string; description: string; revision: number;
  sourceSkillId: string | null; sourceVersionId: string | null; sourcePackageHash: string | null;
  archivedAt: string | null; createdAt: string; updatedAt: string;
}
export interface SkillDetail extends SkillSummary { currentVersion: SkillSnapshot }
export interface SkillPackage {
  format: 'personal-skill'; schemaVersion: 1;
  source: { skillId: string; versionId: string; versionNumber: number };
  skill: SkillContent; digest: string;
}
export interface Preference { id: string; ownerId: string; name: string; rule: string; revision: number; createdAt: string; updatedAt: string }
export interface PreferenceInput { name: string; rule: string; confirmed: boolean }
export interface Page<T> { items: T[]; page: number; pageSize: number; hasMore: boolean }
export type ArchiveFilter = 'exclude' | 'only' | 'include';
export interface SkillDraft { name: string; description: string; document: Record<DocumentField, string> }
export const FIELD_LABELS: Record<DocumentField, string> = {
  applicability: '适用条件', inputRequirements: '输入素材要求', planningMethod: '场景规划方法', productPreservation: '产品保持规则',
  generationStrategy: '生成策略', refinementStrategy: '精修策略', checklist: '检查清单', outputStructure: '输出结构',
};
