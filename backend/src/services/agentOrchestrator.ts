import { fetch as undiciFetch } from 'undici';
import { v4 as uuidv4 } from 'uuid';
import { logger } from '../utils/logger';
import { generateProductSuitePrompts, loadConfiguredEcommerceSkills, EcommerceSkill, ProductSuitePromptItem } from './visionPrompt';
import { generateImage } from './generation';
import { prisma } from '../utils/prisma';
import { imageUrlForAccess } from './imageAccess';

const CODEX_BASE_URL = 'http://127.0.0.1:8787/proxy/codex/v1';
const CODEX_MODEL = 'gpt-5.6-sol';
const CODEX_TIMEOUT_MS = 120_000;
const MAX_AGENT_TASKS = 14;

type AgentTaskStatus = 'queued' | 'planning' | 'generating' | 'completed' | 'partial' | 'failed';

export interface AgentTaskRequest {
  userId: string;
  product: string;
  productImage: string;
  productImages: string[];
  referenceImages: string[];
  platform: string;
  requirement?: string;
  skillId: string;
  provider: string;
  model: string;
  count: number;
  mainCount: number;
  detailCount: number;
  width: number;
  height: number;
  strength?: number;
}

export interface AgentTaskItem {
  id: string;
  imageType: 'main' | 'detail';
  title: string;
  prompt: string;
  negativePrompt: string;
  size: '1024x1024' | '1024x1792';
  conversionDriver: 'visual' | 'pain' | 'emotion';
  onImageHeadline: string;
  supportLabels: string[];
  styleLock: string;
  status: AgentTaskStatus;
  imageUrl: string;
  generationId: string;
  error: string;
}

export interface AgentTask {
  id: string;
  userId: string;
  status: AgentTaskStatus;
  skill: EcommerceSkill;
  items: AgentTaskItem[];
  error: string;
  createdAt: string;
  updatedAt: string;
}

const tasks = new Map<string, AgentTask>();

function taskView(task: AgentTask): AgentTask {
  return JSON.parse(JSON.stringify(task)) as AgentTask;
}

function codexOutputText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const record = payload as Record<string, unknown>;
  if (typeof record.output_text === 'string') return record.output_text;
  if (!Array.isArray(record.output)) return '';
  return record.output.flatMap(item => {
    if (!item || typeof item !== 'object' || !Array.isArray((item as Record<string, unknown>).content)) return [];
    return ((item as Record<string, unknown>).content as unknown[]).map(content => {
      if (!content || typeof content !== 'object') return '';
      const value = content as Record<string, unknown>;
      return typeof value.text === 'string' ? value.text : '';
    });
  }).join('');
}

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] || text;
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Codex returned no JSON task plan');
  return JSON.parse(fenced.slice(start, end + 1));
}

export function buildCodexPlanningPrompt(
  request: AgentTaskRequest,
  skill: EcommerceSkill,
  visualPlan: ProductSuitePromptItem[],
): string {
  return [
    'You are the final controlled ecommerce image workflow director.',
    'Do not use shell, filesystem, database, credentials, or external tools.',
    'A multimodal vision model has already inspected every authoritative product view and optional style reference. Refine its grounded shot plan; never discard or contradict product facts.',
    'Return JSON only: {"items":[{"imageType":"main|detail","title":"...","prompt":"...","negativePrompt":"...","size":"1024x1024|1024x1792","conversionDriver":"visual|pain|emotion","onImageHeadline":"...","supportLabels":["..."],"styleLock":"..."}]}',
    `Product: ${request.product}`,
    `Target platform: ${request.platform}`,
    `Confirmed requirement: ${request.requirement || 'Create a conversion-focused ecommerce main image and detail image set.'}`,
    `Requested image pack: ${request.mainCount} main images followed by ${request.detailCount} PDP detail images; total ${request.count}.`,
    `Main images must be 1024x1024. PDP detail images must be 1024x1792. Preserve the split and order from the grounded plan.`,
    `Authoritative product views analysed: ${request.productImages.length}`, 
    `Style-only references analysed: ${request.referenceImages.length}`,
    `Skill: ${skill.name}`,
    `Skill analysis focus: ${skill.analysisFocus.join('; ')}`,
    `Skill task plan: ${skill.taskPlan.join(' -> ')}`,
    `Skill quality rules: ${skill.qualityRules.join('; ')}`,
    `Grounded multimodal shot plan: ${JSON.stringify(visualPlan)}`,
    'Hard rules: all product views describe the same real product and are authoritative. Style references can influence only composition, lighting, palette, background, camera language, whitespace, and layout. Never copy a reference product, person, logo, text, package, or brand.',
    'Preserve visible shape, proportions, colour, material, construction, labels, logos, and accessories. Do not invent claims, functions, specifications, materials, colours, text, packaging, or included items.',
    'Preserve the grounded primary conversion driver and Buyer Reason logic. Every frame must move one conversion job forward.',
    'Keep the exact same Campaign Style Lock at the beginning of every prompt. Keep one clear conversion purpose, one short headline, and concise labels per image.',
  ].join('\n');
}

async function askCodex(
  request: AgentTaskRequest,
  skill: EcommerceSkill,
  visualPlan: ProductSuitePromptItem[],
): Promise<AgentTaskItem[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), CODEX_TIMEOUT_MS);
  try {
    const prompt = buildCodexPlanningPrompt(request, skill, visualPlan);
    let response: Awaited<ReturnType<typeof undiciFetch>> | undefined;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      response = await undiciFetch(`${CODEX_BASE_URL}/responses`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: CODEX_MODEL, input: prompt }),
        signal: controller.signal,
      });
      if (response.ok || ![429, 502, 503, 504].includes(response.status) || attempt === 3) break;
      await new Promise(resolve => setTimeout(resolve, attempt * 1_500));
    }
    if (!response?.ok) throw new Error(`Codex planner returned HTTP ${response?.status || 502}`);
    const payload: unknown = await response.json();
    const parsed = extractJson(codexOutputText(payload)) as { items?: unknown };
    if (!Array.isArray(parsed.items) || parsed.items.length !== request.count) {
      throw new Error('Codex returned an invalid task count');
    }
    return parsed.items.slice(0, MAX_AGENT_TASKS).map((value, index) => {
      const item = value && typeof value === 'object' ? value as Record<string, unknown> : {};
      const grounded = visualPlan[index];
      const imageType: AgentTaskItem['imageType'] = index < request.mainCount ? 'main' : 'detail';
      const size: AgentTaskItem['size'] = imageType === 'main' ? '1024x1024' : '1024x1792';
      const conversionDriver = ['visual', 'pain', 'emotion'].includes(String(item.conversionDriver))
        ? item.conversionDriver as AgentTaskItem['conversionDriver']
        : grounded.conversionDriver || 'visual';
      return {
        id: uuidv4(),
        imageType,
        title: String(item.title || grounded.scene || `任务 ${index + 1}`).slice(0, 100),
        prompt: String(item.prompt || grounded.prompt || '').trim().slice(0, 4000),
        negativePrompt: String(item.negativePrompt || grounded.negativePrompt || '').trim().slice(0, 2000),
        size,
        conversionDriver,
        onImageHeadline: String(item.onImageHeadline || grounded.onImageHeadline || '').trim().slice(0, 100),
        supportLabels: Array.isArray(item.supportLabels) ? item.supportLabels.filter(value => typeof value === 'string').map(String).slice(0, 4) : grounded.supportLabels || [],
        styleLock: String(item.styleLock || grounded.styleLock || '').trim().slice(0, 1500),
        status: 'queued' as const,
        imageUrl: '',
        generationId: '',
        error: '',
      };
    }).filter(item => item.prompt);
  } finally {
    clearTimeout(timeout);
  }
}

async function executeTask(task: AgentTask, request: AgentTaskRequest): Promise<void> {
  task.status = 'planning';
  task.updatedAt = new Date().toISOString();
  try {
    const groundedPlan = await generateProductSuitePrompts({
      product: request.product,
      platform: request.platform,
      count: request.count,
      mainCount: request.mainCount,
      detailCount: request.detailCount,
      skillId: task.skill.id,
      extra: request.requirement,
      productImage: request.productImage,
      productImages: request.productImages,
      referenceImages: request.referenceImages,
    });
    let items: AgentTaskItem[];
    try {
      items = await askCodex(request, task.skill, groundedPlan.prompts);
    } catch (codexError) {
      logger.warn(`Codex planning unavailable; using grounded multimodal plan [${task.id}]`, codexError);
      items = groundedPlan.prompts.map((item, index): AgentTaskItem => ({
        id: uuidv4(),
        imageType: index < request.mainCount ? 'main' : 'detail',
        title: item.scene,
        prompt: item.prompt,
        negativePrompt: item.negativePrompt,
        size: index < request.mainCount ? '1024x1024' : '1024x1792',
        conversionDriver: item.conversionDriver || 'visual',
        onImageHeadline: item.onImageHeadline || '',
        supportLabels: item.supportLabels || [],
        styleLock: item.styleLock || '',
        status: 'queued',
        imageUrl: '',
        generationId: '',
        error: '',
      }));
    }
    if (items.length !== request.count || items.filter(item => item.imageType === 'main').length !== request.mainCount) {
      throw new Error('套图规划未返回正确的主图与详情图数量');
    }
    const sharedStyleLock = items.find(item => item.styleLock)?.styleLock || groundedPlan.prompts.find(item => item.styleLock)?.styleLock || '';
    task.items = items.map(item => ({
      ...item,
      styleLock: sharedStyleLock,
      prompt: sharedStyleLock && !item.prompt.startsWith(sharedStyleLock)
        ? `${sharedStyleLock}\n\n${item.prompt}`.slice(0, 4000)
        : item.prompt,
    }));
    task.status = 'generating';
    task.updatedAt = new Date().toISOString();
    await Promise.allSettled(task.items.map(async item => {
      try {
        item.status = 'generating';
        item.error = '';
        task.updatedAt = new Date().toISOString();
        const result = await generateImage({
          prompt: item.prompt,
          negPrompt: item.negativePrompt,
          provider: request.provider,
          model: request.model,
          style: 'default',
          productCategory: request.product,
          width: 1024,
          height: item.imageType === 'main' ? 1024 : 1792,
          quality: 'hd',
          sourceImage: request.productImage,
          strength: request.strength,
        }, 'agent-worker', request.userId);
        const deadline = Date.now() + 10 * 60_000;
        let record: { imageUrl: string; status: string; error: string | null; isPublic: boolean; accessToken: string } | null = null;
        while (Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 2_000));
          record = await prisma.generatedImage.findUnique({ where: { id: result.id }, select: { imageUrl: true, status: true, error: true, isPublic: true, accessToken: true } });
          if (record?.status === 'completed' || record?.status === 'failed') break;
        }
        if (record?.status !== 'completed') {
          throw new Error(record?.status === 'failed' ? record.error || '绘图模型生成失败' : '绘图任务超时');
        }
        item.imageUrl = imageUrlForAccess(record);
        item.generationId = result.id;
        item.status = 'completed';
      } catch (error) {
        item.status = 'failed';
        item.error = error instanceof Error ? error.message : '生成失败';
      } finally {
        task.updatedAt = new Date().toISOString();
      }
    }));
    const successCount = task.items.filter(item => item.status === 'completed').length;
    task.status = successCount === task.items.length ? 'completed' : successCount > 0 ? 'partial' : 'failed';
    task.error = task.status === 'partial' ? `${successCount}/${task.items.length} 张生成成功` : task.error;
  } catch (error) {
    task.status = 'failed';
    task.error = error instanceof Error ? error.message : 'Agent 执行失败';
    logger.error(`Agent ecommerce task failed [${task.id}]`, error);
  }
  task.updatedAt = new Date().toISOString();
}

import { trackMaintenanceWork } from './maintenance';

export async function createAgentTask(request: AgentTaskRequest): Promise<AgentTask> {
  const skills = await loadConfiguredEcommerceSkills();
  const skill = skills.find(item => item.id === request.skillId) || skills[0];
  const task: AgentTask = {
    id: uuidv4(),
    userId: request.userId,
    status: 'queued',
    skill,
    items: [],
    error: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  tasks.set(task.id, task);
  void trackMaintenanceWork(() => executeTask(task, request))
    .catch(error => logger.error('Agent execution failed during tracked work', error));
  return taskView(task);
}

export function getAgentTask(id: string, userId: string): AgentTask | null {
  const task = tasks.get(id);
  return task && task.userId === userId ? taskView(task) : null;
}
