import { HttpError } from '../utils/httpError';
import { CREATION_STAGES, CreationStage, ImageKind, MAX_SCHEME_IMAGES, validateImagePlan } from './creationWorkflow';

export const DEFAULT_SUITE_PACK_ID = 'ecommerce-product-set';
export const GENERATE_PROMPT_MAX = 4000;

export type SuiteExpandStage = 'samples' | 'results';
export type ShotSource = 'product';
export type ShotStyleRef = 'sample' | 'none';

export interface SuiteShotSlot {
  id: string;
  kind: ImageKind;
  title: string;
  description: string;
  defaultCount: number;
  minCount: number;
  maxCount: number;
  dependsOn: string[];
  source: ShotSource;
  styleRef: ShotStyleRef;
  brief: string;
}

export interface SuitePack {
  id: string;
  version: number;
  name: string;
  description: string;
  stages: CreationStage[];
  sample: { slotId: string; count: number; brief: string };
  slots: SuiteShotSlot[];
}

export interface SuitePackSummary {
  id: string;
  version: number;
  name: string;
  description: string;
  slotIds: string[];
}

export interface ExpandSuiteInput {
  packId?: string;
  packVersion?: number;
  stage: SuiteExpandStage;
  requirement: string;
  directionPrompt: string;
  counts?: Record<string, number>;
  skillId?: string;
}

export interface SuiteShotTask {
  taskId: string;
  slotId: string;
  kind: ImageKind;
  title: string;
  index: number;
  count: number;
  prompt: string;
  dependsOn: string[];
  source: ShotSource;
  styleRef: ShotStyleRef;
}

export interface SuitePlan {
  packId: string;
  packVersion: number;
  skillId?: string;
  stage: SuiteExpandStage;
  tasks: SuiteShotTask[];
}

const PRODUCT_FACT = '以产品原图为事实基准，不得改变产品外形、图案、文字与颜色。';
const SAMPLE_STYLE = '参考已选试样的色调、背景与构图，但试样不得改写产品事实。';

const ECOMMERCE_PRODUCT_SET_V1: SuitePack = {
  id: DEFAULT_SUITE_PACK_ID,
  version: 1,
  name: '电商产品套图',
  description: '用主图、场景图、细节图三个槽位钉死一套图，再按槽位逐张调用生图模型。',
  stages: [...CREATION_STAGES],
  sample: {
    slotId: 'scene',
    count: 2,
    brief: '方向试样。只确定色调、背景和构图，必须保持产品外形、图案、颜色与原图一致。',
  },
  slots: [
    {
      id: 'main',
      kind: 'main',
      title: '产品主图',
      description: '完整展示主体，适合第一视觉位',
      defaultCount: 2,
      minCount: 0,
      maxCount: 10,
      dependsOn: [],
      source: 'product',
      styleRef: 'sample',
      brief: '产品主图。完整展示商品主体，构图干净，适合电商第一视觉位。',
    },
    {
      id: 'scene',
      kind: 'scene',
      title: '使用场景图',
      description: '背景、道具和光线形成平台差异',
      defaultCount: 3,
      minCount: 0,
      maxCount: 10,
      dependsOn: [],
      source: 'product',
      styleRef: 'sample',
      brief: '使用场景图。用场景、道具和光线形成平台差异，产品仍必须可识别。',
    },
    {
      id: 'detail',
      kind: 'detail',
      title: '产品细节图',
      description: '突出图案、材质和真实结构',
      defaultCount: 2,
      minCount: 0,
      maxCount: 10,
      dependsOn: [],
      source: 'product',
      styleRef: 'sample',
      brief: '产品细节图。突出图案、材质和真实结构，不得发明原图没有的细节。',
    },
  ],
};

const PACKS: Record<string, SuitePack[]> = {
  [DEFAULT_SUITE_PACK_ID]: [ECOMMERCE_PRODUCT_SET_V1],
};

function text(value: unknown, label: string, max: number, required = false): string {
  if (typeof value !== 'string') throw new HttpError(400, `Invalid ${label}`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new HttpError(400, `Invalid ${label}`);
  if (trimmed.length > max) throw new HttpError(400, `Invalid ${label}`);
  return trimmed;
}

function packVersions(id: string): SuitePack[] {
  const versions = PACKS[id];
  if (!versions?.length) throw new HttpError(404, 'Suite pack not found');
  return versions;
}

export function listSuitePacks(): SuitePackSummary[] {
  return Object.values(PACKS).map(versions => {
    const pack = versions[versions.length - 1];
    return {
      id: pack.id,
      version: pack.version,
      name: pack.name,
      description: pack.description,
      slotIds: pack.slots.map(slot => slot.id),
    };
  });
}

export function getSuitePack(id: string, version?: number): SuitePack {
  const versions = packVersions(id);
  if (version === undefined) return versions[versions.length - 1];
  const pack = versions.find(item => item.version === version);
  if (!pack) throw new HttpError(404, 'Suite pack version not found');
  return pack;
}

function resolvePack(input: ExpandSuiteInput): SuitePack {
  const packId = input.packId?.trim() || DEFAULT_SUITE_PACK_ID;
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(packId)) throw new HttpError(400, 'Invalid packId');
  if (input.packVersion !== undefined && (!Number.isSafeInteger(input.packVersion) || input.packVersion < 1)) {
    throw new HttpError(400, 'Invalid packVersion');
  }
  return getSuitePack(packId, input.packVersion);
}

function slotById(pack: SuitePack, slotId: string): SuiteShotSlot {
  const slot = pack.slots.find(item => item.id === slotId);
  if (!slot) throw new HttpError(400, `Suite pack is missing slot ${slotId}`);
  return slot;
}

function clampPrompt(value: string): string {
  if (value.length <= GENERATE_PROMPT_MAX) return value;
  const keep = '\n' + PRODUCT_FACT;
  const budget = GENERATE_PROMPT_MAX - keep.length;
  return (budget > 0 ? value.slice(0, budget).trimEnd() : '') + keep;
}

function shotPrompt(base: string, title: string, index: number, count: number, brief: string, styleRef: ShotStyleRef): string {
  const lines = [
    base,
    '',
    `图片槽位：${title} ${index}/${count}`,
    brief,
    PRODUCT_FACT,
  ];
  if (styleRef === 'sample') lines.push(SAMPLE_STYLE);
  return clampPrompt(lines.join('\n'));
}

function taskId(slotId: string, index: number): string {
  return `${slotId}-${index}`;
}

function expandSlot(slot: SuiteShotSlot, count: number, base: string, styleRef = slot.styleRef): SuiteShotTask[] {
  if (count === 0) return [];
  return Array.from({ length: count }, (_, offset) => {
    const index = offset + 1;
    return {
      taskId: taskId(slot.id, index),
      slotId: slot.id,
      kind: slot.kind,
      title: slot.title,
      index,
      count,
      prompt: shotPrompt(base, slot.title, index, count, slot.brief, styleRef),
      dependsOn: [],
      source: slot.source,
      styleRef,
    };
  });
}

function normalizeCounts(pack: SuitePack, counts: Record<string, number> | undefined): Record<string, number> {
  const source = counts && typeof counts === 'object' && !Array.isArray(counts) ? counts : {};
  const normalized: Record<string, number> = {};
  for (const slot of pack.slots) {
    const raw = source[slot.id];
    const count = raw === undefined ? slot.defaultCount : raw;
    if (!Number.isSafeInteger(count) || count < slot.minCount || count > slot.maxCount) {
      throw new HttpError(400, `Slot ${slot.id} must request between ${slot.minCount} and ${slot.maxCount} images`);
    }
    normalized[slot.id] = count;
  }
  for (const key of Object.keys(source)) {
    if (!pack.slots.some(slot => slot.id === key)) throw new HttpError(400, `Unknown image slot ${key}`);
  }
  return normalized;
}

function expandSamples(pack: SuitePack, base: string): SuiteShotTask[] {
  const slot = slotById(pack, pack.sample.slotId);
  const count = pack.sample.count;
  if (!Number.isSafeInteger(count) || count < 1 || count > 10) {
    throw new HttpError(400, 'Suite pack sample count is invalid');
  }
  return Array.from({ length: count }, (_, offset) => {
    const index = offset + 1;
    return {
      taskId: taskId('sample', index),
      slotId: slot.id,
      kind: slot.kind,
      title: '方向试样',
      index,
      count,
      prompt: shotPrompt(base, '方向试样', index, count, pack.sample.brief, 'none'),
      dependsOn: [],
      source: slot.source,
      styleRef: 'none',
    };
  });
}

function expandResults(pack: SuitePack, counts: Record<string, number>, base: string): SuiteShotTask[] {
  const rows = pack.slots
    .filter(slot => counts[slot.id] > 0)
    .map(slot => ({
      id: slot.id,
      kind: slot.kind,
      title: slot.title,
      count: counts[slot.id],
      requirement: slot.brief,
    }));
  if (!rows.length) throw new HttpError(400, 'Configure at least one image slot');
  validateImagePlan(rows);
  return pack.slots.flatMap(slot => expandSlot(slot, counts[slot.id], base));
}

export function expandSuitePack(input: ExpandSuiteInput): SuitePlan {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Invalid suite expand request');
  if (input.stage !== 'samples' && input.stage !== 'results') throw new HttpError(400, 'Invalid suite expand stage');
  const pack = resolvePack(input);
  const requirement = text(input.requirement ?? '', 'requirement', 10_000);
  const directionPrompt = text(input.directionPrompt, 'directionPrompt', GENERATE_PROMPT_MAX, true);
  const base = directionPrompt || requirement;
  if (input.skillId !== undefined && input.skillId !== '') {
    text(input.skillId, 'skillId', 64, true);
    if (!/^[a-z0-9][a-z0-9_-]{2,63}$/.test(input.skillId)) throw new HttpError(400, 'Invalid skillId');
  }
  const tasks = input.stage === 'samples'
    ? expandSamples(pack, base)
    : expandResults(pack, normalizeCounts(pack, input.counts), base);
  if (tasks.length > MAX_SCHEME_IMAGES) throw new HttpError(400, `A scheme can request at most ${MAX_SCHEME_IMAGES} new images per run`);
  return {
    packId: pack.id,
    packVersion: pack.version,
    skillId: input.skillId || undefined,
    stage: input.stage,
    tasks,
  };
}
