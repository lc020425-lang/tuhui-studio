export const PLATFORM_NAME = '图绘';
export const PLATFORM_ENGLISH_NAME = 'TUHUI';
export const PLATFORM_ICON = '/brand/tuhui-icon.webp';

const LEGACY_NAMES = new Set(['AI 绘图平台', 'AI Drawing Platform', 'ChatGPT2API', 'AI 绘图']);

/** Upgrade the old default while preserving names chosen in site settings. */
export function platformName(configured?: string): string {
  const name = configured?.trim();
  return !name || LEGACY_NAMES.has(name) ? PLATFORM_NAME : name;
}
