import { prisma } from '../utils/prisma';
import { logger } from '../utils/logger';
import { maskEditingSupported, type ModelCapabilities } from './aiProviders/types';
import {
  getProvider,
  isCustomImageApiProtocol,
  isCustomLanguageApiProtocol,
  isCustomProviderName,
  isCustomVideoApiProtocol,
  isSupportedProvider,
  LANGUAGE_GROUP_CAPABILITY_KEY,
  parseCustomModelCapabilities,
} from './aiProviders';
import { DEFAULT_LOGICAL_MODEL_KEYS, LOGICAL_CAPABILITIES, LogicalCapability, MODEL_CATALOG_MODE_KEY, ModelCatalogMode, normalizeLogicalSlug } from './logicalProvider';

/**
 * 模型路由（参考 VOZEB 的「渠道 → 逻辑模型」设计）。
 *
 * - 渠道：每条 ApiConfig 记录（内置或自定义供应商），声明协议、密钥和上游模型。
 * - 逻辑模型：用户选择的稳定模型名。渠道保存后自动把同名上游模型合并为一个逻辑模型，
 *   每个渠道成为一条绑定；管理员可调整优先级、启停或新建别名模型。
 * - 解析：按优先级挑选启用且健康的绑定；健康状态在渠道明确失败后短暂冷却，
 *   冷却中的绑定排到最后而不是删除，所有绑定都冷却时仍可尝试最高优先级。
 */

export const BUILT_IN_PROVIDER_LABELS: Readonly<Record<string, string>> = Object.freeze({
  aicat: 'AICAT 988665',
  doubao: '豆包 Seedream',
  openai: 'OpenAI',
  gemini: 'Gemini',
  grok: 'Grok (xAI)',
});

export interface ChannelRow {
  provider: string;
  displayName: string | null;
  isActive: boolean;
  models: string;
  capabilities: string | null;
  apiProtocol: string | null;
}

export interface ChannelModelEntry {
  capability: LogicalCapability;
  upstreamModel: string;
  flags: ModelCapabilities;
}

const EMPTY_FLAGS: ModelCapabilities = { textToImage: false, imageToImage: false, strength: false, maskEditing: false };

export function channelLabel(row: Pick<ChannelRow, 'provider' | 'displayName'>): string {
  if (isCustomProviderName(row.provider)) return row.displayName?.trim() || row.provider;
  return BUILT_IN_PROVIDER_LABELS[row.provider] || row.displayName?.trim() || row.provider;
}

export function parseChannelModels(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? [...new Set(parsed.filter((model): model is string => typeof model === 'string').map(model => model.trim()).filter(Boolean))]
      : [];
  } catch {
    return [];
  }
}

/**
 * Which (capability, upstream model) pairs a channel can serve. Mirrors what the
 * generation paths accept: custom providers by protocol + per-model flags,
 * built-in adapters by their own capability tables.
 */
export function channelModelEntries(row: ChannelRow): ChannelModelEntry[] {
  const models = parseChannelModels(row.models);
  if (isCustomProviderName(row.provider)) {
    const capabilities = parseCustomModelCapabilities(row.capabilities);
    const protocol = row.apiProtocol || 'openai-images';
    if (isCustomLanguageApiProtocol(protocol)) {
      const marked = models.filter(model => capabilities[model]?.text === true || capabilities[model]?.multimodal === true);
      const marker = capabilities[LANGUAGE_GROUP_CAPABILITY_KEY];
      const languageModels = marked.length > 0 ? marked : marker?.text === true || marker?.multimodal === true ? models : [];
      return languageModels.map(model => ({
        capability: 'text' as const,
        upstreamModel: model,
        flags: { ...EMPTY_FLAGS, text: true, multimodal: (capabilities[model] ?? marker)?.multimodal === true },
      }));
    }
    const entries: ChannelModelEntry[] = [];
    for (const model of models) {
      const flags = capabilities[model];
      if (!flags) continue;
      if (isCustomImageApiProtocol(protocol) && (flags.textToImage || flags.imageToImage)) {
        entries.push({ capability: 'image', upstreamModel: model, flags: { ...flags, maskEditing: maskEditingSupported(flags, { protocol, builtIn: false }) } });
      }
      if (isCustomVideoApiProtocol(protocol) && (flags.textToVideo || flags.imageToVideo || flags.keyframes)) {
        entries.push({ capability: 'video', upstreamModel: model, flags: { ...flags } });
      }
    }
    return entries;
  }
  if (!isSupportedProvider(row.provider)) return [];
  const adapter = getProvider(row.provider);
  return models.flatMap(model => {
    const flags = adapter.getModelCapabilities(model);
    return flags && (flags.textToImage || flags.imageToImage)
      ? [{ capability: 'image' as const, upstreamModel: model, flags: { ...flags, maskEditing: maskEditingSupported(flags, { protocol: row.apiProtocol, builtIn: true }) } }]
      : [];
  });
}

function pairKey(capability: string, provider: string, upstreamModel: string): string {
  return `${capability}\u0000${provider}\u0000${upstreamModel.trim().toLowerCase()}`;
}

function modelKey(capability: string, slug: string): string {
  return `${capability}\u0000${slug}`;
}

// ─── Synchronisation ────────────────────────────────────────────────────────

export interface ExistingLogicalModel {
  id: string;
  capability: string;
  slug: string;
  name: string;
  managed: boolean;
  sortOrder: number;
  bindings: Array<{ id: string; provider: string; upstreamModel: string; priority: number }>;
}

export interface LogicalModelSyncPlan {
  createModels: Array<{
    capability: LogicalCapability;
    slug: string;
    name: string;
    sortOrder: number;
    bindings: Array<{ provider: string; upstreamModel: string; priority: number }>;
  }>;
  addBindings: Array<{ logicalModelId: string; provider: string; upstreamModel: string; priority: number }>;
  removeBindingIds: string[];
  removeModelIds: string[];
}

/**
 * Pure reconciliation of the channel catalog with stored logical models.
 * Channel order (oldest first) seeds binding priority for new models; bindings
 * added to an existing model go last so an administrator's ordering survives.
 */
export function planLogicalModelSync(channels: ChannelRow[], existing: ExistingLogicalModel[]): LogicalModelSyncPlan {
  const offered = new Map<string, { capability: LogicalCapability; slug: string; entries: Array<{ provider: string; upstreamModel: string }> }>();
  const offeredPairs = new Set<string>();
  for (const channel of channels) {
    for (const entry of channelModelEntries(channel)) {
      const slug = normalizeLogicalSlug(entry.upstreamModel);
      if (!slug) continue;
      offeredPairs.add(pairKey(entry.capability, channel.provider, entry.upstreamModel));
      const key = modelKey(entry.capability, slug);
      const group = offered.get(key) || { capability: entry.capability, slug, entries: [] };
      if (!group.entries.some(item => item.provider === channel.provider && item.upstreamModel.toLowerCase() === entry.upstreamModel.toLowerCase())) {
        group.entries.push({ provider: channel.provider, upstreamModel: entry.upstreamModel });
      }
      offered.set(key, group);
    }
  }

  const plan: LogicalModelSyncPlan = { createModels: [], addBindings: [], removeBindingIds: [], removeModelIds: [] };
  const existingByKey = new Map(existing.map(model => [modelKey(model.capability, model.slug), model]));
  let nextSortOrder = existing.reduce((max, model) => Math.max(max, model.sortOrder), 0);

  for (const model of existing) {
    const stale = model.bindings.filter(binding => !offeredPairs.has(pairKey(model.capability, binding.provider, binding.upstreamModel)));
    plan.removeBindingIds.push(...stale.map(binding => binding.id));
    if (model.managed && !offered.has(modelKey(model.capability, model.slug))) plan.removeModelIds.push(model.id);
  }

  for (const [key, group] of offered) {
    const current = existingByKey.get(key);
    if (current) {
      if (!current.managed) continue;
      const removed = new Set(plan.removeBindingIds);
      const kept = current.bindings.filter(binding => !removed.has(binding.id));
      let priority = kept.reduce((max, binding) => Math.max(max, binding.priority), 0);
      for (const entry of group.entries) {
        const bound = kept.some(binding => binding.provider === entry.provider
          && binding.upstreamModel.toLowerCase() === entry.upstreamModel.toLowerCase());
        if (!bound) plan.addBindings.push({ logicalModelId: current.id, ...entry, priority: ++priority });
      }
      continue;
    }
    plan.createModels.push({
      capability: group.capability,
      slug: group.slug,
      name: group.entries[0].upstreamModel,
      sortOrder: ++nextSortOrder,
      bindings: group.entries.map((entry, index) => ({ ...entry, priority: index + 1 })),
    });
  }
  return plan;
}

export interface LogicalModelSyncSummary {
  created: number;
  removed: number;
  bindingsAdded: number;
  bindingsRemoved: number;
}

let syncChain: Promise<unknown> = Promise.resolve();

/** Reconcile logical models with every channel. Serialized per process; safe to call after each channel change. */
export function syncLogicalModels(): Promise<LogicalModelSyncSummary> {
  const run = syncChain.then(() => syncLogicalModelsNow(), () => syncLogicalModelsNow());
  syncChain = run.catch(() => undefined);
  return run;
}

async function syncLogicalModelsNow(): Promise<LogicalModelSyncSummary> {
  return prisma.$transaction(async tx => {
    const [channels, existing] = await Promise.all([
      tx.apiConfig.findMany({
        select: { provider: true, displayName: true, isActive: true, models: true, capabilities: true, apiProtocol: true },
        orderBy: { createdAt: 'asc' },
      }),
      tx.logicalModel.findMany({
        select: {
          id: true, capability: true, slug: true, name: true, managed: true, sortOrder: true,
          bindings: { select: { id: true, provider: true, upstreamModel: true, priority: true } },
        },
      }),
    ]);
    const plan = planLogicalModelSync(channels, existing);
    if (plan.removeModelIds.length) await tx.logicalModel.deleteMany({ where: { id: { in: plan.removeModelIds } } });
    if (plan.removeBindingIds.length) await tx.logicalModelBinding.deleteMany({ where: { id: { in: plan.removeBindingIds } } });
    for (const model of plan.createModels) {
      await tx.logicalModel.create({
        data: {
          capability: model.capability,
          slug: model.slug,
          name: model.name,
          sortOrder: model.sortOrder,
          managed: true,
          bindings: { create: model.bindings },
        },
      });
    }
    if (plan.addBindings.length) await tx.logicalModelBinding.createMany({ data: plan.addBindings, skipDuplicates: true });
    return {
      created: plan.createModels.length,
      removed: plan.removeModelIds.length,
      bindingsAdded: plan.addBindings.length + plan.createModels.reduce((sum, model) => sum + model.bindings.length, 0),
      bindingsRemoved: plan.removeBindingIds.length,
    };
  });
}

/**
 * Sync after a channel write. Never throws: the channel save already succeeded, and
 * the next save, the admin「重新同步」button or a restart reconciles again.
 */
export async function syncLogicalModelsSafely(reason: string): Promise<LogicalModelSyncSummary | null> {
  try {
    const summary = await syncLogicalModels();
    if (summary.created || summary.removed || summary.bindingsAdded || summary.bindingsRemoved) {
      logger.info(`Logical models synced after ${reason}: +${summary.created}/-${summary.removed} models, +${summary.bindingsAdded}/-${summary.bindingsRemoved} bindings`);
    }
    return summary;
  } catch (error) {
    logger.warn(`Logical model sync after ${reason} failed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

// ─── Channel health ─────────────────────────────────────────────────────────

export const HEALTH_BASE_COOLDOWN_MS = 30_000;
export const HEALTH_MAX_COOLDOWN_MS = 5 * 60_000;

export interface ChannelHealthState {
  provider: string;
  upstreamModel: string;
  consecutiveFailures: number;
  cooldownUntil: Date | null;
  lastError: string;
  lastFailureAt: Date | null;
  lastSuccessAt: Date | null;
}

export function healthKey(provider: string, upstreamModel: string): string {
  return `${provider}\u0000${upstreamModel.trim().toLowerCase()}`;
}

export function cooldownMs(consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return 0;
  return Math.min(HEALTH_MAX_COOLDOWN_MS, HEALTH_BASE_COOLDOWN_MS * 2 ** (consecutiveFailures - 1));
}

export interface ProviderFailureSignal {
  status_code?: number | null;
  retryable?: boolean;
  error_type?: string | null;
  upstream_error_code?: string | null;
}

const FAILOVER_QUOTA_ERROR_CODES = new Set([
  'insufficient_quota',
  'image_quota_exhausted',
  'quota_exhausted',
  'auth_invalid',
  'invalid_api_key',
  'no_available_account',
]);

/** Errors that say something about the channel itself (auth, quota, outage, timeout). */
export function isChannelHealthSignal(signal: ProviderFailureSignal): boolean {
  if (signal.retryable === true) return true;
  if (signal.error_type === 'timeout' || signal.error_type === 'connect_timeout') return true;
  if (signal.upstream_error_code && FAILOVER_QUOTA_ERROR_CODES.has(signal.upstream_error_code.toLowerCase())) return true;
  const status = signal.status_code ?? 0;
  return [401, 402, 403, 404, 408, 429].includes(status) || (status >= 500 && status <= 599);
}

/**
 * Errors rejected before the upstream did billable work. Only these may move a
 * task to another channel; a timeout or 5xx can mean the image was produced.
 */
export function isFailoverEligible(signal: ProviderFailureSignal): boolean {
  if (signal.retryable === true) return true;
  if (signal.upstream_error_code && FAILOVER_QUOTA_ERROR_CODES.has(signal.upstream_error_code.toLowerCase())) return true;
  return [401, 402, 403, 404].includes(signal.status_code ?? 0);
}

function safeHealthError(message: string): string {
  return message
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/(x-api-key|x-goog-api-key|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

/** Best-effort: health is advisory and must never fail a generation. */
export async function recordChannelSuccess(provider: string, upstreamModel: string): Promise<void> {
  try {
    await prisma.modelChannelHealth.updateMany({
      where: {
        provider,
        upstreamModel: upstreamModel.trim(),
        OR: [{ consecutiveFailures: { gt: 0 } }, { cooldownUntil: { not: null } }],
      },
      data: { consecutiveFailures: 0, cooldownUntil: null, lastSuccessAt: new Date() },
    });
  } catch (error) {
    logger.warn(`Unable to record channel success [${provider}/${upstreamModel}]: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function recordChannelFailure(provider: string, upstreamModel: string, message: string): Promise<void> {
  const model = upstreamModel.trim();
  try {
    const current = await prisma.modelChannelHealth.findUnique({
      where: { provider_upstreamModel: { provider, upstreamModel: model } },
      select: { consecutiveFailures: true },
    });
    const consecutiveFailures = (current?.consecutiveFailures || 0) + 1;
    const now = new Date();
    const data = {
      consecutiveFailures,
      cooldownUntil: new Date(now.getTime() + cooldownMs(consecutiveFailures)),
      lastError: safeHealthError(message || '渠道请求失败'),
      lastFailureAt: now,
    };
    await prisma.modelChannelHealth.upsert({
      where: { provider_upstreamModel: { provider, upstreamModel: model } },
      update: data,
      create: { provider, upstreamModel: model, ...data },
    });
  } catch (error) {
    logger.warn(`Unable to record channel failure [${provider}/${upstreamModel}]: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function resetChannelHealth(provider?: string): Promise<number> {
  const result = await prisma.modelChannelHealth.deleteMany({ where: provider ? { provider } : {} });
  return result.count;
}

async function loadHealth(providers: string[]): Promise<Map<string, ChannelHealthState>> {
  if (!providers.length) return new Map();
  try {
    const rows = await prisma.modelChannelHealth.findMany({ where: { provider: { in: [...new Set(providers)] } } });
    return new Map(rows.map(row => [healthKey(row.provider, row.upstreamModel), row]));
  } catch (error) {
    logger.warn(`Channel health unavailable; routing by priority only: ${error instanceof Error ? error.message : String(error)}`);
    return new Map();
  }
}

// ─── Resolution ─────────────────────────────────────────────────────────────

export interface LogicalBindingRecord {
  id: string;
  provider: string;
  upstreamModel: string;
  priority: number;
  enabled: boolean;
  channel: ChannelRow;
}

export interface LogicalModelRecord {
  id: string;
  capability: string;
  slug: string;
  name: string;
  description: string;
  enabled: boolean;
  sortOrder: number;
  managed: boolean;
  bindings: LogicalBindingRecord[];
}

export interface LogicalCandidate {
  logicalModelId: string;
  slug: string;
  name: string;
  capability: LogicalCapability;
  bindingId: string;
  provider: string;
  channelLabel: string;
  upstreamModel: string;
  priority: number;
  apiProtocol: string | null;
  flags: ModelCapabilities;
  coolingUntil: Date | null;
}

export type CandidateFilter = (flags: ModelCapabilities, candidate: Omit<LogicalCandidate, 'flags'>) => boolean;

/**
 * Ordered routes for one logical model: priority first, then healthy before
 * cooling. Disabled models, bindings, inactive channels and models the channel no
 * longer offers are dropped.
 */
export function orderLogicalCandidates(
  model: LogicalModelRecord,
  health: Map<string, ChannelHealthState> = new Map(),
  filter?: CandidateFilter,
  now = Date.now(),
): LogicalCandidate[] {
  if (!model.enabled || !(LOGICAL_CAPABILITIES as readonly string[]).includes(model.capability)) return [];
  const capability = model.capability as LogicalCapability;
  const candidates: LogicalCandidate[] = [];
  for (const binding of model.bindings) {
    if (!binding.enabled || !binding.channel?.isActive) continue;
    const entry = channelModelEntries(binding.channel).find(item => item.capability === capability
      && item.upstreamModel.toLowerCase() === binding.upstreamModel.toLowerCase());
    if (!entry) continue;
    const state = health.get(healthKey(binding.provider, entry.upstreamModel));
    const coolingUntil = state?.cooldownUntil && state.cooldownUntil.getTime() > now ? state.cooldownUntil : null;
    const base = {
      logicalModelId: model.id,
      slug: model.slug,
      name: model.name,
      capability,
      bindingId: binding.id,
      provider: binding.provider,
      channelLabel: channelLabel(binding.channel),
      upstreamModel: entry.upstreamModel,
      priority: binding.priority,
      apiProtocol: binding.channel.apiProtocol,
      coolingUntil,
    };
    if (filter && !filter(entry.flags, base)) continue;
    candidates.push({ ...base, flags: entry.flags });
  }
  const byPriority = (left: LogicalCandidate, right: LogicalCandidate) => left.priority - right.priority
    || left.provider.localeCompare(right.provider)
    || left.bindingId.localeCompare(right.bindingId);
  const healthy = candidates.filter(candidate => !candidate.coolingUntil).sort(byPriority);
  const cooling = candidates.filter(candidate => candidate.coolingUntil)
    .sort((left, right) => left.coolingUntil!.getTime() - right.coolingUntil!.getTime() || byPriority(left, right));
  return [...healthy, ...cooling];
}

const BINDING_INCLUDE = {
  bindings: {
    include: {
      channel: { select: { provider: true, displayName: true, isActive: true, models: true, capabilities: true, apiProtocol: true } },
    },
  },
} as const;

export async function listLogicalModels(capability?: LogicalCapability): Promise<LogicalModelRecord[]> {
  return prisma.logicalModel.findMany({
    where: capability ? { capability } : undefined,
    include: BINDING_INCLUDE,
    orderBy: [{ capability: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
  });
}

export async function findLogicalModel(capability: LogicalCapability, slug: string): Promise<LogicalModelRecord | null> {
  const normalized = normalizeLogicalSlug(slug);
  if (!normalized) return null;
  return prisma.logicalModel.findUnique({
    where: { capability_slug: { capability, slug: normalized } },
    include: BINDING_INCLUDE,
  });
}

export async function resolveLogicalCandidates(
  capability: LogicalCapability,
  slug: string,
  filter?: CandidateFilter,
): Promise<LogicalCandidate[]> {
  const model = await findLogicalModel(capability, slug);
  if (!model) return [];
  const health = await loadHealth(model.bindings.map(binding => binding.provider));
  return orderLogicalCandidates(model, health, filter);
}

export interface LogicalCatalogEntry {
  slug: string;
  name: string;
  description: string;
  capability: LogicalCapability;
  /** Union of what any route can do; the router filters per request. */
  flags: ModelCapabilities;
  candidates: LogicalCandidate[];
}

export function unionFlags(candidates: Array<{ flags: ModelCapabilities }>): ModelCapabilities {
  return candidates.reduce<ModelCapabilities>((merged, candidate) => ({
    textToImage: merged.textToImage || candidate.flags.textToImage,
    imageToImage: merged.imageToImage || candidate.flags.imageToImage,
    strength: merged.strength || candidate.flags.strength,
    maskEditing: merged.maskEditing === true || candidate.flags.maskEditing === true,
    textToVideo: merged.textToVideo || candidate.flags.textToVideo === true,
    imageToVideo: merged.imageToVideo || candidate.flags.imageToVideo === true,
    keyframes: merged.keyframes || candidate.flags.keyframes === true,
    text: merged.text || candidate.flags.text === true,
    multimodal: merged.multimodal || candidate.flags.multimodal === true,
  }), { ...EMPTY_FLAGS, textToVideo: false, imageToVideo: false, keyframes: false, text: false, multimodal: false });
}

/** Enabled logical models of one capability that currently have at least one route. */
export async function logicalCatalog(capability: LogicalCapability): Promise<LogicalCatalogEntry[]> {
  const models = await prisma.logicalModel.findMany({
    where: { capability, enabled: true },
    include: BINDING_INCLUDE,
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
  const health = await loadHealth(models.flatMap(model => model.bindings.map(binding => binding.provider)));
  return models.flatMap(model => {
    const candidates = orderLogicalCandidates(model, health);
    return candidates.length ? [{
      slug: model.slug,
      name: model.name,
      description: model.description,
      capability,
      flags: unionFlags(candidates),
      candidates,
    }] : [];
  });
}

export async function loadAllChannelHealth(): Promise<ChannelHealthState[]> {
  return prisma.modelChannelHealth.findMany({ orderBy: [{ provider: 'asc' }, { upstreamModel: 'asc' }] });
}

// ─── Defaults & catalog mode ────────────────────────────────────────────────

export interface ModelRoutingSettings {
  defaults: Record<LogicalCapability, string>;
  catalogMode: ModelCatalogMode;
}

export async function loadModelRoutingSettings(): Promise<ModelRoutingSettings> {
  const keys = [...Object.values(DEFAULT_LOGICAL_MODEL_KEYS), MODEL_CATALOG_MODE_KEY];
  const rows = await prisma.siteConfig.findMany({ where: { key: { in: keys } }, select: { key: true, value: true } });
  const values = Object.fromEntries(rows.map(row => [row.key, row.value]));
  return {
    defaults: {
      text: normalizeLogicalSlug(values[DEFAULT_LOGICAL_MODEL_KEYS.text]),
      image: normalizeLogicalSlug(values[DEFAULT_LOGICAL_MODEL_KEYS.image]),
      video: normalizeLogicalSlug(values[DEFAULT_LOGICAL_MODEL_KEYS.video]),
    },
    catalogMode: 'channels',
  };
}

/** Default slug of a capability when it still resolves to at least one route. */
export async function resolvableDefaultModel(capability: LogicalCapability, settings?: ModelRoutingSettings): Promise<string> {
  const current = settings ?? await loadModelRoutingSettings();
  const slug = current.defaults[capability];
  if (!slug) return '';
  return (await resolveLogicalCandidates(capability, slug)).length ? slug : '';
}
