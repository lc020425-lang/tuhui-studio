import type { SkillDocument } from '../skills/types';
import type { CommercePlatform, ProductProject } from '../../api';
export type { CommercePlatform, ProductProject };
/** Wire-only mirror of backend/src/creation/types.ts. Server code is never bundled. */
export type CreationStage = 'requirements' | 'directions' | 'samples' | 'configuration' | 'results';
export type ReferenceRole = 'product-subject' | 'product-detail' | 'scene-reference';
export interface MaterialInput { assetVersionId: string; role: ReferenceRole; description: string }
export interface SkillInput { skillId: string; versionId: string }
export interface CreationInputs { requirements: string; productFacts: string; modelSelection: string; references: MaterialInput[]; skill: SkillInput | null }
export interface MaterialSnapshot extends MaterialInput { referenceId: string; assetId: string; name: string; mime: string; width: number; height: number; bytes: number; checksum: string; contentPath: string; previewPath: string; projectId: string | null }
/** Workspace reads attach this authorization flag; unavailable paths and metadata are redacted. */
export interface MaterialView extends MaterialSnapshot { available: boolean }
export interface SkillSnapshot { skillId: string; versionId: string; name: string; number: number; document: SkillDocument }
export interface DirectionContent { title: string; palette: string; background: string; lighting: string; composition: string; purpose: string; prompt: string; risks: string[] }
export interface PlanningDirection extends DirectionContent { id: string }
export interface PlanningConflict { message: string; sources: Array<'platform' | 'product-facts' | 'requirements' | 'skill'> }
export interface PlanningOutput { summary: string; directions: PlanningDirection[]; warnings: string[]; conflicts: PlanningConflict[] }
export interface PlanningModel { selection: string; provider: string; model: string; label: string }
export interface PlanningCatalog { models: PlanningModel[]; configured: boolean; message: string }
export type PlanningStatus = 'running' | 'succeeded' | 'failed' | 'interrupted';
export interface PlanningRunView { id: string; inputRevision: number; status: PlanningStatus; createdAt: string; finishedAt: string | null; modelSelection: string; stale: boolean; errorCode: string | null; errorMessage: string | null; output: PlanningOutput | null }
export interface SchemeIdentity { id: string; name: string; projectId: string; platformId: string; visibility: 'inherit' | 'private' | 'internal'; ownerId: string; createdById: string }
export interface SchemeSummary extends SchemeIdentity { managed: boolean; stage: CreationStage }
export type ReadableSkill = (SkillSnapshot & { available: true }) | { skillId: string; versionId: string; available: false } | null;
export interface WorkspaceView { scheme: SchemeIdentity; revision: number; inputRevision: number; stage: CreationStage; managed: boolean; legacyDraftPresent: boolean; inputs: CreationInputs; references: MaterialView[]; skill: ReadableSkill; dependencyWarnings: string[]; selectedDirection: { id: string; runId: string; directionId: string; inputRevision: number; content: DirectionContent } | null; runs: PlanningRunView[]; runsHasMore: boolean; nextPhaseAvailable: boolean }
export interface PlanningSnapshot { schemaVersion: 1; schemeId: string; inputRevision: number; project: { id: string; sku: string; name: string; revision: number; productRules: Record<string, unknown> }; platform: { id: string; name: string; rulesVersion: number; rules: Record<string, unknown> }; inputs: CreationInputs; materials: MaterialSnapshot[]; skill: SkillSnapshot | { skillId: string; versionId: string; available: false } | null; precedence: string[]; model: { selection: string; provider: string; model: string } }
export interface WorkspaceDraft { name: string; visibility: SchemeSummary['visibility']; platformId: string; inputs: CreationInputs }
export interface SaveWorkspace extends WorkspaceDraft { revision: number; adoptLegacy?: boolean }
export interface Page<T> { items: T[]; page: number; pageSize: number; hasMore: boolean }
