import type { AgentSkill as AgentSkillRow, Prisma } from '@prisma/client';
import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { HttpError } from '../utils/httpError';

/**
 * Agent Skill 库（参考 VOZEB 的 Agent Skills：分类、触发词、能力约束和启停）。
 *
 * 一个 Skill 是一份可复用的创作规则：
 * - instructions：完整规则，注入创作 Agent 的规划与每个任务；
 * - promptSuffix：精简约束，工作台直接生图时追加到提示词；
 * - analysisFocus / taskPlan / qualityRules：电商套图（suite）规划使用的结构化字段。
 * 内置 Skill 随版本更新内容，管理员可以停用或修改；「恢复默认」会回到内置版本。
 */

export const SKILL_WORKSPACES = ['agent', 'workspace', 'canvas', 'video', 'suite'] as const;
export type SkillWorkspace = typeof SKILL_WORKSPACES[number];
export const SKILL_SOURCES = ['builtin', 'custom', 'json', 'github'] as const;
export type SkillSource = typeof SKILL_SOURCES[number];
export const SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{2,63}$/;
export const SKILL_RATIOS = ['1:1', '4:5', '3:4', '2:3', '9:16', '4:3', '3:2', '16:9'] as const;
export const SKILL_QUALITIES = ['low', 'medium', 'high', 'standard', 'hd'] as const;

export const SKILL_LIMITS = Object.freeze({
  name: 60,
  description: 240,
  plannerSummary: 240,
  instructions: 6000,
  promptSuffix: 800,
  keywords: 30,
  keyword: 24,
  structuredItems: 12,
  structuredItem: 300,
  maxSkills: 200,
});

export interface SkillDefaultConfig {
  ratio?: typeof SKILL_RATIOS[number];
  quality?: typeof SKILL_QUALITIES[number];
  count?: number;
}

export interface AgentSkill {
  id: string;
  name: string;
  description: string;
  plannerSummary: string;
  instructions: string;
  promptSuffix: string;
  enabled: boolean;
  keywords: string[];
  workspaces: SkillWorkspace[];
  action: 'generate' | 'edit';
  requiresReference: boolean;
  defaultConfig: SkillDefaultConfig;
  analysisFocus: string[];
  taskPlan: string[];
  qualityRules: string[];
  source: SkillSource;
  sourceUrl: string;
  sourceRepository: string;
  sourcePath: string;
  sourceCommit: string;
  sourceContentHash: string;
  license: string;
  sortOrder: number;
  updatedAt?: string;
}

/** What ordinary users see in pickers. */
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

function structured(focus: string[], plan: string[], rules: string[]): string {
  return [
    `分析重点：${focus.join('；')}`,
    `执行步骤：${plan.join(' → ')}`,
    `质量规则：${rules.join('；')}`,
  ].join('\n');
}

const SUITE_MAIN_DETAIL = {
  focus: ['商品主体与材质', '核心卖点与可验证功能', '适合电商转化的构图和信息层级'],
  plan: ['产品事实分析', '检索目标平台品类热门风格类型', '主图任务拆分', '详情图任务拆分', '生成提示词与负面约束', '批量生图与结果整理'],
  rules: ['商品主体必须保持一致', '不得凭空添加品牌、文字或不存在的功能', '主图清晰突出主体，详情图展示真实使用价值'],
};
const SUITE_HERO = {
  focus: ['商品轮廓和识别点', '第一眼视觉焦点', '背景、留白与平台展示比例'],
  plan: ['商品识别', '主视觉方向拆分', '背景与光线规划', '主图提示词生成', '主图批量生成'],
  rules: ['商品完整可见', '视觉焦点集中', '避免复杂背景和无依据装饰'],
};
const SUITE_DETAIL_STORY = {
  focus: ['材质与工艺细节', '用户使用场景', '可视化卖点和信任要素'],
  plan: ['产品细节识别', '卖点分组', '详情场景拆分', '分镜提示词生成', '详情图批量生成'],
  rules: ['细节必须来自产品图', '禁止夸大功效', '每张图表达一个清晰卖点'],
};
const SUITE_STYLE_LOCK = {
  focus: ['判断视觉驱动、痛点驱动或情感价值驱动', '识别产品事实、受众、平台和核心转化目标', '建立固定色板、冷暖调、光线、背景、字体和布局的 Campaign Style Lock', '匹配主图、生活方式、细节特写、信息图、UGC、场景和营销素材类型'],
  plan: ['建立视觉简报与转化驱动力诊断', '检索目标平台品类热门风格类型', '生成 Campaign Style Lock 并原样应用到全部分镜', '规划商品主图和 PDP 详情页图片序列', '按每张图的目标生成精简可执行 Prompt', '调用参考图生图并保持产品一致性', '检查整套图的色板、光线、背景和布局漂移'],
  rules: ['商品事实只来自产品图和用户确认信息', '固定 2-3 个主色与 1 个强调色并使用明确色值', '每张图明确产品占比和至少 45% 留白', '每条 Prompt 包含具体负面约束，禁止假 Logo、水印和无证据承诺', '整套图禁止色板、字体、光线、背景和图标风格漂移', '一张图只表达一个主要转化目标'],
};

type BuiltinSkill = Omit<AgentSkill, 'enabled' | 'source' | 'sourceUrl' | 'sourceRepository' | 'sourcePath' | 'sourceCommit' | 'sourceContentHash' | 'license' | 'updatedAt'>;

export const BUILTIN_AGENT_SKILLS: readonly BuiltinSkill[] = Object.freeze([
  {
    id: 'main-detail-commerce',
    name: '电商主图＋详情图',
    description: '先识别商品事实，再拆分主图、卖点图、细节图和场景图，输出一整套电商图。',
    plannerSummary: '用户要一整套商品图（主图 + 详情/卖点/场景）时使用。',
    instructions: structured(SUITE_MAIN_DETAIL.focus, SUITE_MAIN_DETAIL.plan, SUITE_MAIN_DETAIL.rules),
    promptSuffix: '如提供参考图，商品主体、外形、颜色、材质和标识必须与参考产品一致；画面干净、主体清晰，不添加不存在的文字、品牌或功能。',
    keywords: ['套图', '主图', '详情图', '卖点图', '电商', '一整套'],
    workspaces: ['suite', 'agent'],
    action: 'generate',
    requiresReference: false,
    defaultConfig: { quality: 'high' },
    analysisFocus: SUITE_MAIN_DETAIL.focus,
    taskPlan: SUITE_MAIN_DETAIL.plan,
    qualityRules: SUITE_MAIN_DETAIL.rules,
    sortOrder: 1,
  },
  {
    id: 'product-hero',
    name: '高转化商品主图',
    description: '围绕点击率和首屏识别度，生成主体突出、背景克制的商品主图。',
    plannerSummary: '需要商品主图、白底图、首图或点击率导向的单张产品图时使用。',
    instructions: structured(SUITE_HERO.focus, SUITE_HERO.plan, SUITE_HERO.rules),
    promptSuffix: '电商主图构图：商品完整居中，占画面约 60%-75%，纯净浅色或白色背景，柔和均匀的商业布光与自然投影，边缘清晰、材质真实；不加文字、水印和无关装饰。',
    keywords: ['主图', '白底图', '首图', '商品图', '点击率', '淘宝', '京东', '拼多多', 'Amazon'],
    workspaces: ['suite', 'agent', 'workspace', 'canvas'],
    action: 'generate',
    requiresReference: false,
    defaultConfig: { ratio: '1:1', quality: 'high' },
    analysisFocus: SUITE_HERO.focus,
    taskPlan: SUITE_HERO.plan,
    qualityRules: SUITE_HERO.rules,
    sortOrder: 2,
  },
  {
    id: 'detail-story',
    name: '详情页卖点故事',
    description: '围绕材质、功能、使用场景和信任感拆解详情页，每张图讲清一个卖点。',
    plannerSummary: '需要详情页、卖点图、细节图或信息图时使用。',
    instructions: structured(SUITE_DETAIL_STORY.focus, SUITE_DETAIL_STORY.plan, SUITE_DETAIL_STORY.rules),
    promptSuffix: '详情页卖点图：一张图只表达一个卖点，用特写或使用场景直观呈现，预留干净的文案区域；细节必须来自真实产品，禁止夸大功效和虚构参数。',
    keywords: ['详情页', '卖点', '细节图', '信息图', 'PDP', '材质', '工艺'],
    workspaces: ['suite', 'agent', 'workspace'],
    action: 'generate',
    requiresReference: false,
    defaultConfig: { ratio: '3:4', quality: 'high' },
    analysisFocus: SUITE_DETAIL_STORY.focus,
    taskPlan: SUITE_DETAIL_STORY.plan,
    qualityRules: SUITE_DETAIL_STORY.rules,
    sortOrder: 3,
  },
  {
    id: 'ecom-details-image',
    name: 'Ecom Details · Campaign Style Lock',
    description: '锁定整套视觉语言，按转化驱动力规划主图、PDP 详情图、社媒和营销素材，防止整套图风格漂移。',
    plannerSummary: '一次生成多张且要求风格统一（同色板、同光线、同版式）的商品物料时使用。',
    instructions: structured(SUITE_STYLE_LOCK.focus, SUITE_STYLE_LOCK.plan, SUITE_STYLE_LOCK.rules),
    promptSuffix: '保持整套统一的视觉锁定：同一色板、冷暖调、光线方向、背景材质与版式留白；商品事实只来自产品图，禁止假 Logo、水印和无证据的承诺。',
    keywords: ['整套', '统一风格', '风格锁定', 'Style Lock', '系列', '营销素材'],
    workspaces: ['suite', 'agent'],
    action: 'generate',
    requiresReference: false,
    defaultConfig: { quality: 'high' },
    analysisFocus: SUITE_STYLE_LOCK.focus,
    taskPlan: SUITE_STYLE_LOCK.plan,
    qualityRules: SUITE_STYLE_LOCK.rules,
    sortOrder: 4,
  },
  {
    id: 'lifestyle-scene',
    name: '场景生活图',
    description: '把商品放进目标用户的真实使用场景，传达使用价值和氛围感。',
    plannerSummary: '需要使用场景、生活方式、氛围图或种草场景时使用。',
    instructions: [
      '先明确目标人群、使用时刻和地点，再选择一个最能体现核心价值的场景，不堆砌多个场景。',
      '商品是画面主角：放在视觉焦点，比例真实，外形、颜色、材质、标识与参考产品一致。',
      '道具和环境服务于卖点，色调与商品协调，避免与商品抢视线的高饱和元素。',
      '使用自然光或柔和的环境光，保留真实的阴影和反射，镜头语言接近专业商业摄影。',
      '有人物时只做辅助：动作自然、与商品发生真实互动，避免夸张表情和不合理肢体。',
      '不得生成画面文字、水印、虚构品牌或不存在的配件。',
    ].join('\n'),
    promptSuffix: '真实使用场景的商业生活方式摄影：商品为视觉焦点、比例真实，环境与道具服务于卖点，柔和自然光与真实阴影；商品外观与参考一致，不加文字和水印。',
    keywords: ['场景图', '生活方式', '氛围', '使用场景', '种草', 'lifestyle'],
    workspaces: ['agent', 'workspace', 'canvas'],
    action: 'generate',
    requiresReference: false,
    defaultConfig: { ratio: '4:5', quality: 'high' },
    analysisFocus: [],
    taskPlan: [],
    qualityRules: [],
    sortOrder: 5,
  },
  {
    id: 'product-retouch',
    name: '产品精修',
    description: '基于产品原图做商业级精修：去瑕疵、校色、优化光影和背景，不改变产品本身。',
    plannerSummary: '用户上传了产品图并要求精修、修图、换背景、去瑕疵或提升质感时使用。',
    instructions: [
      '必须基于用户提供的产品参考图做编辑，不重新设计产品。',
      '严格保留产品的外形轮廓、比例、颜色、材质、Logo、文字和包装结构，不增删部件。',
      '处理顺序：去除灰尘、划痕、毛边和多余杂物 → 校正白平衡与色偏 → 统一并优化布光、高光和阴影 → 提升材质质感（金属、玻璃、织物、皮革各自真实）。',
      '背景按需求替换为干净的纯色、渐变或简洁场景，主体边缘干净自然，不出现抠图痕迹。',
      '避免过度锐化、塑料感、过曝和不真实的反射；成品应像专业产品摄影师的精修图。',
    ].join('\n'),
    promptSuffix: '基于参考图的产品精修：严格保留产品外形、颜色、材质、Logo 和文字，只去瑕疵、校色、优化光影与背景，边缘干净，质感真实，避免过度锐化和塑料感。',
    keywords: ['精修', '修图', '去瑕疵', '换背景', '校色', '质感', '白底'],
    workspaces: ['agent', 'workspace', 'canvas'],
    action: 'edit',
    requiresReference: true,
    defaultConfig: { quality: 'high' },
    analysisFocus: [],
    taskPlan: [],
    qualityRules: [],
    sortOrder: 6,
  },
  {
    id: 'model-showcase',
    name: '模特展示图',
    description: '生成模特穿戴或手持商品的展示图，突出上身效果和使用方式。',
    plannerSummary: '服饰、鞋包、配饰、美妆等需要模特穿戴、手持或试用效果时使用。',
    instructions: [
      '先确定模特形象（年龄段、风格、气质）与目标人群匹配，再确定姿势和景别。',
      '商品必须清晰可见且细节真实：版型、颜色、图案、面料纹理、五金和 Logo 与参考一致。',
      '姿势自然舒展，展示商品的关键卖点（如版型、垂坠感、容量、佩戴位置），避免遮挡商品。',
      '布光干净、肤色自然；背景简洁或与风格一致的场景，不喧宾夺主。',
      '避免畸形手指、错误肢体、过度磨皮和网红脸；不生成文字和水印。',
    ].join('\n'),
    promptSuffix: '模特穿戴/手持展示：商品清晰可见且版型、颜色、图案、材质与参考一致，姿势自然、不遮挡卖点，干净布光与简洁背景，肤色自然，避免畸形手指和文字水印。',
    keywords: ['模特', '上身', '穿搭', '试穿', '手持', '服装', '鞋包', '配饰'],
    workspaces: ['agent', 'workspace', 'canvas'],
    action: 'generate',
    requiresReference: false,
    defaultConfig: { ratio: '3:4', quality: 'high' },
    analysisFocus: [],
    taskPlan: [],
    qualityRules: [],
    sortOrder: 7,
  },
  {
    id: 'social-promo',
    name: '社媒种草与活动海报',
    description: '面向小红书、抖音、朋友圈和店铺活动的竖版种草图与促销海报。',
    plannerSummary: '需要小红书/抖音封面、种草图、活动海报、Banner 或节日促销视觉时使用。',
    instructions: [
      '先判断用途：种草/UGC 风格追求真实感，活动海报追求冲击力和信息层级，两者不要混用。',
      '种草图：竖版构图，手机实拍语感，自然光、轻微生活感和不完美构图，避免过度精致的 AI 感。',
      '活动海报：明确主视觉焦点和留白，为标题、价格、利益点预留干净区域，节日元素点到为止。',
      '图片模型生成文字容易出错：除非用户明确要求，画面中不生成具体文字，只预留文案位置。',
      '商品外观与参考一致，不出现虚构品牌、二维码、水印或违规宣传用语。',
    ].join('\n'),
    promptSuffix: '社媒/活动视觉：竖版构图，主视觉明确，为标题和利益点预留干净留白区域，画面中不生成具体文字；种草风格保持真实手机实拍感，商品外观与参考一致。',
    keywords: ['小红书', '抖音', '种草', '封面', '海报', 'Banner', '活动', '促销', '节日'],
    workspaces: ['agent', 'workspace', 'canvas'],
    action: 'generate',
    requiresReference: false,
    defaultConfig: { ratio: '3:4', quality: 'high' },
    analysisFocus: [],
    taskPlan: [],
    qualityRules: [],
    sortOrder: 8,
  },
] satisfies BuiltinSkill[]);

const BUILTIN_IDS = new Set(BUILTIN_AGENT_SKILLS.map(skill => skill.id));
export const isBuiltinSkillId = (id: string) => BUILTIN_IDS.has(id);

// ─── Normalisation ──────────────────────────────────────────────────────────

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, max) : '';
}

function stringList(value: unknown, maxItems: number, maxLength: number): string[] {
  const items = Array.isArray(value)
    ? value
    : typeof value === 'string' ? value.split(/[、,，\n]/) : [];
  return [...new Set(items
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.trim().slice(0, maxLength))
    .filter(Boolean))].slice(0, maxItems);
}

function parseJsonList(value: string): unknown {
  try { return JSON.parse(value); } catch { return []; }
}

export function normalizeSkillWorkspaces(value: unknown): SkillWorkspace[] {
  const parsed = stringList(value, SKILL_WORKSPACES.length, 20)
    .filter((item): item is SkillWorkspace => (SKILL_WORKSPACES as readonly string[]).includes(item));
  return parsed.length ? parsed : ['agent'];
}

export function normalizeSkillDefaultConfig(value: unknown): SkillDefaultConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const input = value as Record<string, unknown>;
  const config: SkillDefaultConfig = {};
  const ratio = typeof input.ratio === 'string' ? input.ratio : typeof input.size === 'string' ? input.size : '';
  if ((SKILL_RATIOS as readonly string[]).includes(ratio)) config.ratio = ratio as SkillDefaultConfig['ratio'];
  if (typeof input.quality === 'string' && (SKILL_QUALITIES as readonly string[]).includes(input.quality)) config.quality = input.quality as SkillDefaultConfig['quality'];
  const count = Number(input.count);
  if (Number.isInteger(count) && count >= 1 && count <= 8) config.count = count;
  return config;
}

/**
 * Validates untrusted skill input (admin form, JSON file, URL import, GitHub
 * draft). Throws an HttpError naming the first problem.
 */
export function normalizeAgentSkillInput(value: unknown, defaults: Partial<AgentSkill> = {}): AgentSkill {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Skill 必须是对象');
  const input = value as Record<string, unknown>;
  const id = text(input.id ?? defaults.id, 64).toLowerCase();
  if (!SKILL_ID_PATTERN.test(id)) throw new HttpError(400, `Skill ID「${id || '空'}」无效：需 3-64 位小写字母、数字、- 或 _，且以字母或数字开头`);
  const name = text(input.name ?? defaults.name, SKILL_LIMITS.name);
  if (!name) throw new HttpError(400, `Skill ${id} 缺少名称`);
  const analysisFocus = stringList(input.analysisFocus ?? defaults.analysisFocus, SKILL_LIMITS.structuredItems, SKILL_LIMITS.structuredItem);
  const taskPlan = stringList(input.taskPlan ?? defaults.taskPlan, SKILL_LIMITS.structuredItems, SKILL_LIMITS.structuredItem);
  const qualityRules = stringList(input.qualityRules ?? defaults.qualityRules, SKILL_LIMITS.structuredItems, SKILL_LIMITS.structuredItem);
  // Legacy ecommerce skill files only carry the structured lists.
  const instructions = text(input.instructions ?? defaults.instructions, SKILL_LIMITS.instructions)
    || (analysisFocus.length || taskPlan.length || qualityRules.length ? structured(analysisFocus, taskPlan, qualityRules) : '');
  if (instructions.length < 10) throw new HttpError(400, `Skill ${id} 的执行规则过短（至少 10 个字符）`);
  const description = text(input.description ?? defaults.description, SKILL_LIMITS.description);
  const requestedSource = String(input.source ?? defaults.source);
  const source: SkillSource = requestedSource === 'builtin'
    ? isBuiltinSkillId(id) ? 'builtin' : 'json'
    : (SKILL_SOURCES as readonly string[]).includes(requestedSource) ? requestedSource as SkillSource : 'custom';
  const sortOrder = Number(input.sortOrder ?? defaults.sortOrder ?? 0);
  return {
    id,
    name,
    description,
    plannerSummary: text(input.plannerSummary ?? defaults.plannerSummary, SKILL_LIMITS.plannerSummary) || description.slice(0, SKILL_LIMITS.plannerSummary),
    instructions,
    promptSuffix: text(input.promptSuffix ?? defaults.promptSuffix, SKILL_LIMITS.promptSuffix),
    enabled: (input.enabled ?? defaults.enabled) !== false,
    keywords: stringList(input.keywords ?? defaults.keywords, SKILL_LIMITS.keywords, SKILL_LIMITS.keyword),
    workspaces: normalizeSkillWorkspaces(input.workspaces ?? defaults.workspaces),
    action: (input.action ?? defaults.action) === 'edit' ? 'edit' : 'generate',
    requiresReference: Boolean(input.requiresReference ?? defaults.requiresReference),
    defaultConfig: normalizeSkillDefaultConfig(input.defaultConfig ?? defaults.defaultConfig),
    analysisFocus,
    taskPlan,
    qualityRules,
    source,
    sourceUrl: text(input.sourceUrl ?? defaults.sourceUrl, 500),
    sourceRepository: text(input.sourceRepository ?? defaults.sourceRepository, 160),
    sourcePath: text(input.sourcePath ?? defaults.sourcePath, 500),
    sourceCommit: text(input.sourceCommit ?? defaults.sourceCommit, 64),
    sourceContentHash: text(input.sourceContentHash ?? defaults.sourceContentHash, 64),
    license: text(input.license ?? defaults.license, 120),
    sortOrder: Number.isInteger(sortOrder) && sortOrder >= 0 ? Math.min(sortOrder, 1_000_000) : 0,
  };
}

export function skillFromRow(row: AgentSkillRow): AgentSkill {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    plannerSummary: row.plannerSummary,
    instructions: row.instructions,
    promptSuffix: row.promptSuffix,
    enabled: row.enabled,
    keywords: stringList(parseJsonList(row.keywords), SKILL_LIMITS.keywords, SKILL_LIMITS.keyword),
    workspaces: normalizeSkillWorkspaces(parseJsonList(row.workspaces)),
    action: row.action === 'edit' ? 'edit' : 'generate',
    requiresReference: row.requiresReference,
    defaultConfig: normalizeSkillDefaultConfig((() => { try { return JSON.parse(row.defaultConfig); } catch { return {}; } })()),
    analysisFocus: stringList(parseJsonList(row.analysisFocus), SKILL_LIMITS.structuredItems, SKILL_LIMITS.structuredItem),
    taskPlan: stringList(parseJsonList(row.taskPlan), SKILL_LIMITS.structuredItems, SKILL_LIMITS.structuredItem),
    qualityRules: stringList(parseJsonList(row.qualityRules), SKILL_LIMITS.structuredItems, SKILL_LIMITS.structuredItem),
    source: (SKILL_SOURCES as readonly string[]).includes(row.source) ? row.source as SkillSource : 'custom',
    sourceUrl: row.sourceUrl,
    sourceRepository: row.sourceRepository,
    sourcePath: row.sourcePath,
    sourceCommit: row.sourceCommit,
    sourceContentHash: row.sourceContentHash,
    license: row.license,
    sortOrder: row.sortOrder,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function rowData(skill: AgentSkill): Omit<Prisma.AgentSkillCreateInput, 'id'> {
  return {
    name: skill.name,
    description: skill.description,
    plannerSummary: skill.plannerSummary,
    instructions: skill.instructions,
    promptSuffix: skill.promptSuffix,
    enabled: skill.enabled,
    keywords: JSON.stringify(skill.keywords),
    workspaces: JSON.stringify(skill.workspaces),
    action: skill.action,
    requiresReference: skill.requiresReference,
    defaultConfig: JSON.stringify(skill.defaultConfig),
    analysisFocus: JSON.stringify(skill.analysisFocus),
    taskPlan: JSON.stringify(skill.taskPlan),
    qualityRules: JSON.stringify(skill.qualityRules),
    source: skill.source,
    sourceUrl: skill.sourceUrl,
    sourceRepository: skill.sourceRepository,
    sourcePath: skill.sourcePath,
    sourceCommit: skill.sourceCommit,
    sourceContentHash: skill.sourceContentHash,
    license: skill.license,
    sortOrder: skill.sortOrder,
  };
}

export function builtinSkill(id: string): AgentSkill | null {
  const builtin = BUILTIN_AGENT_SKILLS.find(skill => skill.id === id);
  return builtin ? normalizeAgentSkillInput({ ...builtin, enabled: true, source: 'builtin' }) : null;
}

export function skillSummary(skill: AgentSkill): AgentSkillSummary {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    keywords: skill.keywords,
    workspaces: skill.workspaces,
    action: skill.action,
    requiresReference: skill.requiresReference,
    defaultConfig: skill.defaultConfig,
    // The effective constraint, so clients never need the full rules to apply a skill.
    promptSuffix: skillPromptConstraint(skill),
  };
}

// ─── Persistence ────────────────────────────────────────────────────────────

const LEGACY_ECOMMERCE_SKILLS_KEY = 'ecommerce_agent_skills';
const SEEDED_MARKER_KEY = 'agent_skills_seeded';
let seeding: Promise<void> | null = null;

/**
 * Seeds built-in skills once and imports skills customised in the legacy
 * `ecommerce_agent_skills` site config. Deleted built-ins stay deleted because
 * seeding only runs before the marker exists.
 */
export function ensureAgentSkillsSeeded(): Promise<void> {
  if (!seeding) {
    seeding = seedAgentSkills().catch(error => {
      seeding = null;
      throw error;
    });
  }
  return seeding;
}

async function seedAgentSkills(): Promise<void> {
  const marker = await prisma.siteConfig.findUnique({ where: { key: SEEDED_MARKER_KEY } });
  if (marker) return;
  const legacy = await prisma.siteConfig.findUnique({ where: { key: LEGACY_ECOMMERCE_SKILLS_KEY } });
  const legacySkills: AgentSkill[] = [];
  if (legacy?.value) {
    try {
      const parsed: unknown = JSON.parse(legacy.value);
      for (const [index, item] of (Array.isArray(parsed) ? parsed : []).entries()) {
        try {
          const builtin = item && typeof item === 'object' ? builtinSkill(String((item as { id?: unknown }).id || '')) : null;
          legacySkills.push(normalizeAgentSkillInput(item, {
            ...(builtin || {}),
            workspaces: builtin?.workspaces || ['suite', 'agent'],
            source: builtin ? 'builtin' : 'json',
            sortOrder: builtin?.sortOrder ?? 100 + index,
          }));
        } catch (error) {
          logger.warn(`Skipped legacy ecommerce skill #${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch {
      logger.warn('Legacy ecommerce skill configuration is not valid JSON; built-in skills are used');
    }
  }
  const legacyIds = new Set(legacySkills.map(skill => skill.id));
  const seeds = [
    ...BUILTIN_AGENT_SKILLS.filter(skill => !legacyIds.has(skill.id)).map(skill => builtinSkill(skill.id)!),
    ...legacySkills,
  ];
  await prisma.$transaction(async tx => {
    for (const skill of seeds) {
      await tx.agentSkill.upsert({ where: { id: skill.id }, update: {}, create: { id: skill.id, ...rowData(skill) } });
    }
    await tx.siteConfig.upsert({
      where: { key: SEEDED_MARKER_KEY },
      update: { value: new Date().toISOString() },
      create: { key: SEEDED_MARKER_KEY, value: new Date().toISOString() },
    });
  });
  logger.info(`Seeded ${seeds.length} Agent skill(s)${legacySkills.length ? ` including ${legacySkills.length} from the legacy ecommerce skill configuration` : ''}`);
}

export async function listAgentSkills(options: { workspace?: SkillWorkspace; enabledOnly?: boolean } = {}): Promise<AgentSkill[]> {
  await ensureAgentSkillsSeeded();
  const rows = await prisma.agentSkill.findMany({
    where: options.enabledOnly ? { enabled: true } : undefined,
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
  const skills = rows.map(skillFromRow);
  return options.workspace ? skills.filter(skill => skill.workspaces.includes(options.workspace!)) : skills;
}

/** Enabled skills in the given workspace, in the requested order; unknown ids are dropped. */
export async function selectAgentSkills(ids: string[], workspace: SkillWorkspace): Promise<AgentSkill[]> {
  const wanted = [...new Set(ids.map(id => id.trim().toLowerCase()).filter(Boolean))];
  if (!wanted.length) return [];
  await ensureAgentSkillsSeeded();
  const rows = await prisma.agentSkill.findMany({ where: { id: { in: wanted }, enabled: true } });
  const byId = new Map(rows.map(row => [row.id, skillFromRow(row)]));
  return wanted.flatMap(id => {
    const skill = byId.get(id);
    return skill && skill.workspaces.includes(workspace) ? [skill] : [];
  });
}

export async function getAgentSkill(id: string): Promise<AgentSkill | null> {
  await ensureAgentSkillsSeeded();
  const row = await prisma.agentSkill.findUnique({ where: { id } });
  return row ? skillFromRow(row) : null;
}

export async function createAgentSkill(skill: AgentSkill): Promise<AgentSkill> {
  await ensureAgentSkillsSeeded();
  const count = await prisma.agentSkill.count();
  if (count >= SKILL_LIMITS.maxSkills) throw new HttpError(400, `Skill 数量已达上限 ${SKILL_LIMITS.maxSkills}`);
  if (await prisma.agentSkill.findUnique({ where: { id: skill.id }, select: { id: true } })) {
    throw new HttpError(409, `Skill ID ${skill.id} 已存在`);
  }
  const last = await prisma.agentSkill.aggregate({ _max: { sortOrder: true } });
  const row = await prisma.agentSkill.create({
    data: { id: skill.id, ...rowData({ ...skill, sortOrder: skill.sortOrder || (last._max.sortOrder ?? 0) + 1 }) },
  });
  return skillFromRow(row);
}

export async function updateAgentSkill(id: string, skill: AgentSkill): Promise<AgentSkill> {
  if (skill.id !== id) throw new HttpError(400, '编辑时不能修改 Skill ID');
  const existing = await prisma.agentSkill.findUnique({ where: { id }, select: { source: true } });
  if (!existing) throw new HttpError(404, 'Skill 不存在');
  // A built-in stays tagged built-in so「恢复默认」remains available after edits.
  const row = await prisma.agentSkill.update({ where: { id }, data: rowData({ ...skill, source: existing.source === 'builtin' ? 'builtin' : skill.source }) });
  return skillFromRow(row);
}

export async function setAgentSkillEnabled(id: string, enabled: boolean): Promise<AgentSkill> {
  const row = await prisma.agentSkill.update({ where: { id }, data: { enabled } }).catch(() => null);
  if (!row) throw new HttpError(404, 'Skill 不存在');
  return skillFromRow(row);
}

export async function deleteAgentSkill(id: string): Promise<void> {
  const result = await prisma.agentSkill.deleteMany({ where: { id } });
  if (!result.count) throw new HttpError(404, 'Skill 不存在');
}

export async function resetBuiltinSkill(id: string): Promise<AgentSkill> {
  const builtin = builtinSkill(id);
  if (!builtin) throw new HttpError(400, '只有内置 Skill 可以恢复默认');
  const existing = await prisma.agentSkill.findUnique({ where: { id }, select: { enabled: true, sortOrder: true } });
  const data = rowData({ ...builtin, enabled: existing?.enabled ?? true, sortOrder: existing?.sortOrder ?? builtin.sortOrder });
  const row = await prisma.agentSkill.upsert({ where: { id }, update: data, create: { id, ...data } });
  return skillFromRow(row);
}

export async function reorderAgentSkills(ids: string[]): Promise<void> {
  const unique = [...new Set(ids)];
  await prisma.$transaction(unique.map((id, index) => prisma.agentSkill.updateMany({ where: { id }, data: { sortOrder: index + 1 } })));
}

/** Merge (replace by id) or add imported skills; returns the number written. */
export async function importAgentSkills(skills: AgentSkill[]): Promise<number> {
  await ensureAgentSkillsSeeded();
  const existing = await prisma.agentSkill.findMany({ select: { id: true, source: true } });
  const sources = new Map(existing.map(row => [row.id, row.source]));
  if (existing.length + skills.filter(skill => !sources.has(skill.id)).length > SKILL_LIMITS.maxSkills) {
    throw new HttpError(400, `导入后 Skill 数量将超过上限 ${SKILL_LIMITS.maxSkills}`);
  }
  const last = await prisma.agentSkill.aggregate({ _max: { sortOrder: true } });
  let next = last._max.sortOrder ?? 0;
  await prisma.$transaction(async tx => {
    for (const skill of skills) {
      const source = sources.get(skill.id) === 'builtin' ? 'builtin' : skill.source;
      const data = rowData({ ...skill, source, sortOrder: sources.has(skill.id) ? skill.sortOrder : skill.sortOrder || ++next });
      await tx.agentSkill.upsert({ where: { id: skill.id }, update: data, create: { id: skill.id, ...data } });
    }
  });
  return skills.length;
}

export function parseSkillFile(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.skills)) return record.skills;
    if (typeof record.id === 'string') return [record];
  }
  throw new HttpError(400, 'Skill 文件需要是数组、{ "skills": [...] } 或单个 Skill 对象');
}

export function exportableSkill(skill: AgentSkill): Omit<AgentSkill, 'updatedAt'> {
  const { updatedAt: _updatedAt, ...rest } = skill;
  return rest;
}

// ─── Prompt helpers ─────────────────────────────────────────────────────────

/** Rules block for Agent plans and tasks. */
export function skillInstructionBlock(skills: AgentSkill[]): string {
  return skills
    .map(skill => `【${skill.name}】\n${skill.instructions.trim()}`)
    .join('\n\n')
    .slice(0, 8000);
}

/** Compact constraint for direct image prompts; falls back to the start of the instructions. */
export function skillPromptConstraint(skill: Pick<AgentSkill, 'promptSuffix' | 'instructions'>): string {
  const suffix = skill.promptSuffix.trim();
  if (suffix) return suffix;
  const firstLines = skill.instructions.split('\n').map(line => line.trim()).filter(Boolean).slice(0, 4).join(' ');
  return firstLines.slice(0, 400);
}

export function applySkillsToPrompt(prompt: string, skills: Array<Pick<AgentSkill, 'promptSuffix' | 'instructions'>>, maxLength = 4000): string {
  const constraints = skills.map(skillPromptConstraint).filter(Boolean);
  if (!constraints.length) return prompt.slice(0, maxLength);
  const tail = `\n\n${constraints.join('\n')}`;
  return `${prompt.slice(0, Math.max(0, maxLength - tail.length)).trimEnd()}${tail}`.slice(0, maxLength);
}

/** Suite planning (visionPrompt / ecommerce Agent) consumes the structured fields. */
export function suiteSkillShape(skill: AgentSkill): { id: string; name: string; description: string; analysisFocus: string[]; taskPlan: string[]; qualityRules: string[] } | null {
  const lines = skill.instructions.split('\n').map(line => line.trim()).filter(Boolean);
  const analysisFocus = skill.analysisFocus.length ? skill.analysisFocus : lines.slice(0, 3);
  const taskPlan = skill.taskPlan.length ? skill.taskPlan : ['理解需求与产品事实', '拆分图片任务', '生成提示词与负面约束', '批量生图与结果整理'];
  const qualityRules = skill.qualityRules.length ? skill.qualityRules : lines.slice(3, 9);
  if (!analysisFocus.length || !qualityRules.length) return null;
  return {
    id: skill.id,
    name: skill.name.slice(0, 100),
    description: (skill.description || skill.plannerSummary || skill.name).slice(0, 300),
    analysisFocus: analysisFocus.slice(0, 12),
    taskPlan: taskPlan.slice(0, 12),
    qualityRules: qualityRules.slice(0, 12),
  };
}
