import { describe, expect, it } from 'vitest';
import { HttpError } from '../src/utils/httpError';
import {
  DEFAULT_SUITE_PACK_ID,
  GENERATE_PROMPT_MAX,
  expandSuitePack,
  getSuitePack,
  listSuitePacks,
} from '../src/services/suitePack';

const directionPrompt = '暖色木桌，侧光，干净背景，商品居中。';

describe('suite pack expansion', () => {
  it('lists the latest ecommerce pack and pins v1', () => {
    expect(listSuitePacks()).toEqual([expect.objectContaining({
      id: DEFAULT_SUITE_PACK_ID,
      version: 1,
      slotIds: ['main', 'scene', 'detail'],
    })]);
    expect(getSuitePack(DEFAULT_SUITE_PACK_ID).version).toBe(1);
    expect(getSuitePack(DEFAULT_SUITE_PACK_ID)).not.toHaveProperty('jevGates');
    expect(() => getSuitePack(DEFAULT_SUITE_PACK_ID, 9)).toThrow(HttpError);
    expect(() => getSuitePack('missing-pack')).toThrow('Suite pack not found');
  });

  it('expands a sample stage into two independent shots', () => {
    const plan = expandSuitePack({
      stage: 'samples',
      requirement: '保持杯身图案',
      directionPrompt,
    });
    expect(plan).toMatchObject({ packId: DEFAULT_SUITE_PACK_ID, packVersion: 1, stage: 'samples' });
    expect(plan.tasks).toHaveLength(2);
    expect(plan.tasks.map(task => task.taskId)).toEqual(['sample-1', 'sample-2']);
    expect(plan.tasks.every(task => task.kind === 'scene' && task.styleRef === 'none' && task.source === 'product')).toBe(true);
    expect(plan.tasks[0].prompt).toContain(directionPrompt);
    expect(plan.tasks[0].prompt).toContain('方向试样 1/2');
    expect(plan.tasks[0].prompt).not.toContain('参考已选试样');
  });

  it('expands configured counts into one generation task per image', () => {
    const plan = expandSuitePack({
      packId: DEFAULT_SUITE_PACK_ID,
      packVersion: 1,
      stage: 'results',
      requirement: '保持杯身图案',
      directionPrompt,
      counts: { main: 1, scene: 0, detail: 2 },
      skillId: 'campaign-lock',
    });
    expect(plan.skillId).toBe('campaign-lock');
    expect(plan.tasks.map(task => task.taskId)).toEqual(['main-1', 'detail-1', 'detail-2']);
    expect(plan.tasks[0]).toMatchObject({ kind: 'main', title: '产品主图', styleRef: 'sample', source: 'product' });
    expect(plan.tasks[1].prompt).toContain('产品细节图 1/2');
    expect(plan.tasks.every(task => task.prompt.includes('不得改变产品外形') && task.prompt.includes('参考已选试样'))).toBe(true);
  });

  it('uses pack defaults when counts are omitted and skips empty slots', () => {
    const plan = expandSuitePack({ stage: 'results', requirement: '', directionPrompt });
    expect(plan.tasks).toHaveLength(7);
    expect(plan.tasks.filter(task => task.slotId === 'scene')).toHaveLength(3);
    expect(() => expandSuitePack({
      stage: 'results',
      requirement: '',
      directionPrompt,
      counts: { main: 0, scene: 0, detail: 0 },
    })).toThrow('Configure at least one image slot');
  });

  it('rejects unknown slots, invalid counts, stale versions and oversized prompts', () => {
    expect(() => expandSuitePack({
      stage: 'results',
      requirement: '',
      directionPrompt,
      counts: { main: 1, extra: 1 },
    })).toThrow('Unknown image slot');
    expect(() => expandSuitePack({
      stage: 'results',
      requirement: '',
      directionPrompt,
      counts: { main: 11, scene: 0, detail: 0 },
    })).toThrow('between 0 and 10');
    expect(() => expandSuitePack({
      packVersion: 9,
      stage: 'samples',
      requirement: '',
      directionPrompt,
    })).toThrow('Suite pack version not found');
    expect(() => expandSuitePack({
      stage: 'results',
      requirement: '',
      directionPrompt: 'x'.repeat(GENERATE_PROMPT_MAX + 1),
    })).toThrow('Invalid directionPrompt');
  });
});
