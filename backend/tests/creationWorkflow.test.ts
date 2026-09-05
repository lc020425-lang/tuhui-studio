import { describe, expect, it } from 'vitest';
import { advanceCreationStage, reviseCreationInputs, validateImagePlan, WorkflowState } from '../src/services/creationWorkflow';

const row = { id: 'main', kind: 'main', title: 'Main image', count: 2, requirement: '' };
const sampleState: WorkflowState = {
  stage: 'samples', revision: 3, inputRevision: 1,
  direction: { id: 'direction-a', inputRevision: 1 },
  sample: { assetId: 'sample-a', directionId: 'direction-a', inputRevision: 1 },
};

describe('five stage creation workflow', () => {
  it('advances through all five stages with explicit current selections', () => {
    const initial: WorkflowState = { stage: 'requirements', revision: 1, inputRevision: 1 };
    const directions = advanceCreationStage(initial, 1, 'directions');
    const samples = advanceCreationStage({ ...directions, direction: { id: 'a', inputRevision: 1 } }, 2, 'samples');
    const configuration = advanceCreationStage({ ...samples, sample: { assetId: 'image-a', directionId: 'a', inputRevision: 1 } }, 3, 'configuration');
    const results = advanceCreationStage(configuration, 4, 'results');
    expect(results.stage).toBe('results');
    expect(results.revision).toBe(5);
    expect(() => advanceCreationStage(results, 5, 'results')).toThrow();
    expect(() => advanceCreationStage(results, 5, 'configuration')).toThrow();
  });
  it('rejects a stale sample even when the direction is current', () => {
    expect(() => advanceCreationStage({ ...sampleState, sample: { ...sampleState.sample!, inputRevision: 0 } }, 3, 'configuration')).toThrow('sample');
    expect(() => advanceCreationStage({ ...sampleState, sample: undefined }, 3, 'configuration')).toThrow('sample');
    expect(() => reviseCreationInputs(sampleState, 2)).toThrow('changed');
  });
  it('checks plan size and text boundaries', () => {
    expect(() => validateImagePlan([])).toThrow();
    expect(() => validateImagePlan(Array.from({ length: 21 }, (_, i) => ({ ...row, id: String(i) })))).toThrow();
    expect(() => validateImagePlan([{ ...row, title: 'x'.repeat(81) }])).toThrow();
    expect(() => validateImagePlan([{ ...row, requirement: 'x'.repeat(4001) }])).toThrow();
    expect(validateImagePlan([{ ...row, title: 'x'.repeat(80), requirement: 'x'.repeat(4000), count: 10 }]).total).toBe(10);
  });
  it('counts actual new images without multiplying scenes', () => {
    const plan = validateImagePlan([row, { ...row, id: 'scenes', kind: 'scene', count: 3 }]);
    expect(plan.total).toBe(5);
  });
  it.each([0, -1, 1.5, 11, '2', null])('rejects invalid counts: %s', count => {
    expect(() => validateImagePlan([{ ...row, count }])).toThrow();
  });
  it('rejects duplicate IDs, unsupported types and excessive totals', () => {
    expect(() => validateImagePlan([row, row])).toThrow('unique');
    expect(() => validateImagePlan([{ ...row, kind: 'unknown' }])).toThrow('Unsupported');
    expect(() => validateImagePlan([1, 2, 3, 4].map(id => ({ ...row, id: String(id), count: 10 })))).toThrow('at most 30');
  });
  it('requires a current direction before sample generation', () => {
    expect(() => advanceCreationStage({ stage: 'directions', revision: 1, inputRevision: 1 }, 1, 'samples')).toThrow('direction');
  });
  it('allows only the next stage and rejects stale updates', () => {
    expect(() => advanceCreationStage(sampleState, 3, 'results')).toThrow('current stage');
    expect(() => advanceCreationStage(sampleState, 2, 'configuration')).toThrow('changed');
    expect(advanceCreationStage(sampleState, 3, 'configuration').revision).toBe(4);
    expect(sampleState.revision).toBe(3);
  });
  it('rejects samples from another direction or previous inputs', () => {
    expect(() => advanceCreationStage({ ...sampleState, sample: { ...sampleState.sample!, directionId: 'other' } }, 3, 'configuration')).toThrow('sample');
    expect(() => advanceCreationStage({ ...sampleState, inputRevision: 2 }, 3, 'configuration')).toThrow('direction');
  });
  it('returns to requirements after material edits without mutating history', () => {
    const revised = reviseCreationInputs(sampleState, 3);
    expect(revised).toEqual({ stage: 'requirements', revision: 4, inputRevision: 2 });
    expect(sampleState.sample?.assetId).toBe('sample-a');
  });
});
