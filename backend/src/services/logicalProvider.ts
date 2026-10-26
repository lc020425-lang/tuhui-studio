/**
 * Logical model identifiers shared by routes, the worker and the language client.
 *
 * Kept dependency-free on purpose: request validators and the generation runner
 * import it on every request, so it must not pull Prisma or provider adapters.
 */

/** Reserved provider id. `{ provider: 'logical', model: '<slug>' }` routes through logical models. */
export const LOGICAL_PROVIDER = 'logical';
export const LOGICAL_PROVIDER_LABEL = '推荐模型';

export const LOGICAL_CAPABILITIES = ['text', 'image', 'video'] as const;
export type LogicalCapability = typeof LOGICAL_CAPABILITIES[number];

/** SiteConfig keys holding the default logical model slug per capability. */
export const DEFAULT_LOGICAL_MODEL_KEYS: Readonly<Record<LogicalCapability, string>> = Object.freeze({
  text: 'default_text_model',
  image: 'default_image_model',
  video: 'default_video_model',
});

/** Which models the user-facing catalog shows. */
export const MODEL_CATALOG_MODE_KEY = 'model_catalog_mode';
export const MODEL_CATALOG_MODES = ['mixed', 'logical', 'channels'] as const;
export type ModelCatalogMode = typeof MODEL_CATALOG_MODES[number];

const LANGUAGE_SELECTION_PREFIX = `${LOGICAL_PROVIDER}::`;
const MAX_SLUG_LENGTH = 128;

export function isLogicalProvider(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === LOGICAL_PROVIDER;
}

export function isLogicalCapability(value: unknown): value is LogicalCapability {
  return typeof value === 'string' && (LOGICAL_CAPABILITIES as readonly string[]).includes(value);
}

/** Slugs are case-insensitive keys derived from upstream model ids (`models/` prefixes dropped). */
export function normalizeLogicalSlug(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/^models\//i, '').toLowerCase().slice(0, MAX_SLUG_LENGTH);
}

export function isValidLogicalSlug(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_SLUG_LENGTH
    && value === normalizeLogicalSlug(value)
    && !/[\s|]/.test(value);
}

export function normalizeModelCatalogMode(value: unknown): ModelCatalogMode {
  return typeof value === 'string' && (MODEL_CATALOG_MODES as readonly string[]).includes(value)
    ? value as ModelCatalogMode
    : 'mixed';
}

/** Language model selections use `provider::model`; logical text models use `logical::<slug>`. */
export function logicalLanguageSelection(slug: string): string {
  return `${LANGUAGE_SELECTION_PREFIX}${normalizeLogicalSlug(slug)}`;
}

export function parseLogicalLanguageSelection(selection: unknown): string | null {
  if (typeof selection !== 'string' || !selection.startsWith(LANGUAGE_SELECTION_PREFIX)) return null;
  const slug = normalizeLogicalSlug(selection.slice(LANGUAGE_SELECTION_PREFIX.length));
  return slug || null;
}
