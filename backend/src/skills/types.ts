/** Version-one declarations are inert text, not executable templates or scripts. */
export const DOCUMENT_FIELDS = [
  'applicability', 'inputRequirements', 'planningMethod', 'productPreservation',
  'generationStrategy', 'refinementStrategy', 'checklist', 'outputStructure',
] as const;
export type SkillDocument = Readonly<Record<typeof DOCUMENT_FIELDS[number], readonly string[]>>;
export interface SkillContent {
  readonly name: string;
  readonly description: string;
  readonly document: SkillDocument;
}
export interface SkillSnapshot extends SkillContent {
  readonly id: string;
  readonly skillId: string;
  readonly number: number;
  readonly createdById: string;
  /** ISO-8601 string: unlike Date, it cannot be mutated after Object.freeze. */
  readonly createdAt: string;
}
export interface SkillPackage {
  readonly format: 'personal-skill';
  readonly schemaVersion: 1;
  readonly source: { readonly skillId: string; readonly versionId: string; readonly versionNumber: number };
  readonly skill: SkillContent;
  /** Lowercase SHA-256 hex of canonical JSON for the other four properties. */
  readonly digest: string;
}
export interface Page<T> { items: T[]; page: number; pageSize: number; hasMore: boolean }
export interface Pagination { page: number; pageSize: number }
export interface SkillListOptions extends Pagination { archived: 'exclude' | 'include' | 'only' }
