import { HttpError } from '../utils/httpError';
import { assertRevision } from './projectAccess';

export const CREATION_STAGES = ['requirements', 'directions', 'samples', 'configuration', 'results'] as const;
export type CreationStage = typeof CREATION_STAGES[number];
export type ImageKind = 'main' | 'scene' | 'detail' | 'selling-point' | 'custom';
export interface ImagePlanRow {
  id: string;
  kind: ImageKind;
  title: string;
  count: number;
  requirement: string;
}
export interface WorkflowState {
  stage: CreationStage;
  revision: number;
  inputRevision: number;
  direction?: { id: string; inputRevision: number };
  sample?: { assetId: string; directionId: string; inputRevision: number };
}

export const MAX_SCHEME_IMAGES = 30;

// Count is the actual number of new images, not a hidden per-scene multiplier.
export function validateImagePlan(input: unknown): { rows: ImagePlanRow[]; total: number } {
  if (!Array.isArray(input) || input.length < 1 || input.length > 20) {
    throw new HttpError(400, 'Choose between 1 and 20 image types');
  }
  const ids = new Set<string>();
  const rows = input.map((value): ImagePlanRow => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Invalid image type');
    const { id, kind, title, count, requirement = '' } = value;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || ids.has(id)) {
      throw new HttpError(400, 'Image type IDs must be valid and unique');
    }
    ids.add(id);
    if (!['main', 'scene', 'detail', 'selling-point', 'custom'].includes(kind)) throw new HttpError(400, 'Unsupported image type');
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 80) throw new HttpError(400, 'Image type title is required (maximum 80 characters)');
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1 || count > 10) throw new HttpError(400, 'Each image type must request between 1 and 10 images');
    if (typeof requirement !== 'string' || requirement.length > 4000) throw new HttpError(400, 'Image requirements must contain at most 4000 characters');
    return { id, kind, title: title.trim(), count, requirement: requirement.trim() };
  });
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  if (total > MAX_SCHEME_IMAGES) throw new HttpError(400, `A scheme can request at most ${MAX_SCHEME_IMAGES} new images per run`);
  return { rows, total };
}

// Pure stage validation. Callers must authenticate, check asset ownership and
// persist with an atomic revision predicate. This function never submits jobs.
export function advanceCreationStage(state: WorkflowState, expectedRevision: number, target: CreationStage): WorkflowState {
  assertRevision(expectedRevision, state.revision);
  const from = CREATION_STAGES.indexOf(state.stage);
  const to = CREATION_STAGES.indexOf(target);
  if (from < 0 || to !== from + 1) throw new HttpError(409, 'Complete the current stage before continuing');
  if (target === 'samples' || target === 'configuration' || target === 'results') {
    if (!state.direction || state.direction.inputRevision !== state.inputRevision) {
      throw new HttpError(409, 'Select a direction for the current inputs');
    }
  }
  if (target === 'configuration' || target === 'results') {
    if (!state.sample || state.sample.inputRevision !== state.inputRevision || state.sample.directionId !== state.direction!.id) {
      throw new HttpError(409, 'Select a completed sample for the current direction');
    }
  }
  return { ...state, stage: target, revision: state.revision + 1 };
}

// A material input edit invalidates selections, not historical jobs or assets.
export function reviseCreationInputs(state: WorkflowState, expectedRevision: number): WorkflowState {
  assertRevision(expectedRevision, state.revision);
  return { stage: 'requirements', revision: state.revision + 1, inputRevision: state.inputRevision + 1 };
}
