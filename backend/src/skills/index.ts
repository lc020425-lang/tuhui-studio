import { IdentityActor } from '../identity/types';
import { prisma } from '../utils/prisma';
import { createSkillsService } from './service';

export { createSkillsService } from './service';
export type { SkillsService, SkillDetail } from './service';
export type { SkillContent, SkillDocument, SkillPackage, SkillSnapshot, Page, Pagination, SkillListOptions } from './types';

/** Planning seam only: reauthorizes and returns a deeply frozen validated
 * version. This module never invokes a model, evaluates a template or runs code. */
export function resolveVersion(actor: IdentityActor, skillId: string, versionId: string) {
  return createSkillsService(prisma).resolveVersion(actor, skillId, versionId);
}
