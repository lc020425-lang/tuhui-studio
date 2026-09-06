import { DOCUMENT_FIELDS, FIELD_LABELS, type SkillContent, type SkillDraft, type SkillPackage } from './types';

// Deliberately mirrors the v1 declaration contract. Server validation remains authoritative.
export const LIMITS = { name: 120, description: 1000, entries: 16, entry: 512, preferenceRule: 2000, documentBytes: 48 * 1024, bodyBytes: 64 * 1024 } as const;
export class SkillInputError extends Error {}
const fail = (message: string): never => { throw new SkillInputError(message); };
function object(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value)) || Object.keys(value).some(key => !allowed.includes(key))) {
    return fail('包含不支持的字段或结构，请使用原始技能包与声明式规则。');
  }
  return value as Record<string, unknown>;
}
function text(value: unknown, label: string, maximum: number, allowEmpty = false): void {
  if (typeof value !== 'string' || value.length > maximum || (!allowEmpty && !value.trim())) fail(`${label}须为 ${allowEmpty ? 0 : 1}–${maximum} 个字符，必填内容不能只有空白。`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|```|<\s*\/?\s*script\b|javascript\s*:|\{\{|\}\}|\$\{|<%|%>|^\s*#!/im.test(value as string)) fail(`${label}只能填写声明式文本，不能包含脚本、代码围栏或可执行模板。`);
}
function jsonBytes(value: unknown): number { return new TextEncoder().encode(JSON.stringify(value)).length; }
export function assertBodySize(value: unknown): void {
  if (jsonBytes(value) > LIMITS.bodyBytes) fail('请求体不能超过 64 KiB，请减少内容。');
}
export function validateContent(value: unknown): asserts value is SkillContent {
  const input = object(value, ['name', 'description', 'document']);
  text(input.name, '技能名称', LIMITS.name); text(input.description, '技能说明', LIMITS.description, true);
  const document = object(input.document, DOCUMENT_FIELDS);
  DOCUMENT_FIELDS.forEach(key => {
    const entries = document[key];
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > LIMITS.entries) fail(`${FIELD_LABELS[key]}须填写 1–16 条规则，每行一条。`);
    (entries as unknown[]).forEach(entry => text(entry, FIELD_LABELS[key], LIMITS.entry));
  });
  if (jsonBytes(document) > LIMITS.documentBytes) fail('八项规则的文档总大小不能超过 48 KiB，请精简规则。');
}
export function draftFromContent(content?: SkillContent): SkillDraft {
  return { name: content?.name ?? '', description: content?.description ?? '',
    document: Object.fromEntries(DOCUMENT_FIELDS.map(key => [key, content?.document[key].join('\n') ?? ''])) as SkillDraft['document'] };
}
export function contentFromDraft(draft: SkillDraft, original?: SkillContent): SkillContent {
  const value = { name: draft.name, description: draft.description,
    document: Object.fromEntries(DOCUMENT_FIELDS.map(key => [key,
      original && draft.document[key] === original.document[key].join('\n')
        ? [...original.document[key]] : draft.document[key].split(/\r\n|\n|\r/),
    ])) };
  validateContent(value); assertBodySize(value); return value;
}
export function validId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) fail('标识无效，请重新读取。');
}
export function validRevision(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 2_147_483_647) fail('修订号或版本号无效，请重新读取。');
}
export function validatePackage(value: unknown): asserts value is SkillPackage {
  const input = object(value, ['format', 'schemaVersion', 'source', 'skill', 'digest']);
  if (input.format !== 'personal-skill' || input.schemaVersion !== 1) fail('只支持首版个人技能 JSON 包。');
  const source = object(input.source, ['skillId', 'versionId', 'versionNumber']);
  validId(source.skillId); validId(source.versionId); validRevision(source.versionNumber); validateContent(input.skill);
  if (typeof input.digest !== 'string' || !/^[a-f0-9]{64}$/.test(input.digest)) fail('技能包摘要格式无效，请使用完整的原始导出包。');
  assertBodySize(value);
}
export function parseImportJSON(raw: string): SkillPackage {
  // Bound pasted text before parsing; never evaluate code or recalculate the source digest.
  if (new TextEncoder().encode(raw).length > LIMITS.bodyBytes) fail('粘贴的 JSON 不能超过 64 KiB，请使用紧凑的原始导出包。');
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return fail('JSON 格式无效，请粘贴完整的技能导出包。'); }
  validatePackage(value); return value;
}
export function validatePreference(value: unknown, updating = false): void {
  const input = object(value, updating ? ['name', 'rule', 'confirmed', 'revision'] : ['name', 'rule', 'confirmed']);
  if (input.confirmed !== true) fail('请主动勾选确认，再保存长期偏好。');
  text(input.name, '偏好名称', LIMITS.name); text(input.rule, '偏好规则', LIMITS.preferenceRule);
  if (updating) validRevision(input.revision); assertBodySize(value);
}
export function errorStatus(error: unknown): number | undefined {
  return (error as { response?: { status?: number } } | null)?.response?.status;
}
export function unavailable(error: unknown): boolean { return [401, 403, 404].includes(errorStatus(error) ?? 0); }
export function skillError(error: unknown): string {
  if (error instanceof SkillInputError) return error.message;
  const status = errorStatus(error);
  if (status === 409) return '内容已发生变化，或当前状态不允许此操作。请重新读取后核对；不会自动覆盖已有内容。';
  if (status === 401) return '登录会话已失效，请重新登录。';
  if (status === 403 || status === 404) return '内容不存在或当前账号无权访问，请刷新列表。';
  if (status === 413) return '请求体不能超过 64 KiB，请减少内容。';
  if (status === 415) return '服务器不接受此数据格式，请使用技能 JSON 包。';
  if (status === 400) {
    const backend = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
    if (typeof backend === 'string' && backend.includes('digest')) return '技能包摘要与内容不一致。请获取完整的原始导出包，不要修改来源或包内内容。';
    return '服务器未通过内容校验。请检查字段、规则边界和包格式，保留草稿后重试。';
  }
  return '暂时无法连接服务，请稍后重试。提交中的操作可能已被服务器接收，重试前请核对列表。';
}
