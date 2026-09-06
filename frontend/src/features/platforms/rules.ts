import type { CommercePlatform } from '../../api';

export interface PlatformWrite {
  name: string; description: string; sortOrder: number; isActive: boolean; rules: Record<string, unknown>;
}
export const validVersion = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function inspectRules(value: unknown) {
  const record = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const supported = (key: string) => record !== null && (!Object.prototype.hasOwnProperty.call(record, key)
    || (Array.isArray(record[key]) && record[key].every(item => typeof item === 'string')));
  const editable = supported('mandatory') && supported('defaults');
  return { record, editable,
    mandatory: editable && Array.isArray(record?.mandatory) ? [...record.mandatory] as string[] : [],
    defaults: editable && Array.isArray(record?.defaults) ? [...record.defaults] as string[] : [],
    json: JSON.stringify(value, null, 2) ?? '无法读取既有规则，请重新加载。',
  };
}

export function validateWrite(value: PlatformWrite): PlatformWrite {
  if (!value.name.trim() || value.name.trim().length > 80) throw new Error('平台名称须为 1–80 个字符。');
  if (value.description.trim().length > 2000) throw new Error('平台说明不能超过 2000 个字符。');
  if (!Number.isSafeInteger(value.sortOrder) || value.sortOrder < 0 || value.sortOrder > 10000) throw new Error('显示排序须为 0–10000 的整数。');
  if (!value.rules || typeof value.rules !== 'object' || Array.isArray(value.rules)) throw new Error('既有规则不是 JSON 对象，无法安全保存，请重新加载。');
  // Match the existing backend's JSON.stringify(...).length limit, including all
  // unknown legacy fields; never truncate or delete them to make a write fit.
  if (JSON.stringify(value.rules).length > 20000) throw new Error('完整平台规则（含旧字段）不能超过 20000 个 JSON 字符。');
  return { ...value, name: value.name.trim(), description: value.description.trim() };
}

export function togglePayload(item: CommercePlatform): PlatformWrite {
  // No rule normalization on toggles, including absent or unsupported known keys.
  return validateWrite({ name: item.name, description: item.description, sortOrder: item.sortOrder,
    isActive: !item.isActive, rules: item.rules });
}

export function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined;
  const response = error.response;
  return response && typeof response === 'object' && 'status' in response && typeof response.status === 'number' ? response.status : undefined;
}
export function writeFailure(error: unknown): string {
  const status = errorStatus(error);
  if (status === 401 || status === 403) return '当前登录已失效或没有管理权限。请重新登录或重新加载。';
  if (status === 409) return '平台可能已变更、已不存在或名称已被使用。未自动覆盖，请重新加载最新版本后再编辑。';
  if (status === 400) return '服务器拒绝了字段或版本信息。未自动重试，请重新加载最新版本后再编辑。';
  return '无法确认是否已保存。为避免重复或覆盖，请重新加载最新版本后再操作。';
}
