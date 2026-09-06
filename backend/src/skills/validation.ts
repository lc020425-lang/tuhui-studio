import { createHash } from 'node:crypto';
import { HttpError } from '../utils/httpError';
import { DOCUMENT_FIELDS, Pagination, SkillContent, SkillDocument, SkillListOptions, SkillPackage } from './types';

export const MAX_BODY_BYTES = 64 * 1024;
const MAX_DOCUMENT_BYTES = 48 * 1024;
const MAX_INT = 2_147_483_647;

export function fields(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))
    || Object.keys(value).some(key => !allowed.includes(key))) {
    throw new HttpError(400, 'Unsupported request fields');
  }
  return value as Record<string, unknown>;
}
export function assertBodySize(value: unknown): void {
  let serialized: string | undefined;
  try { serialized = JSON.stringify(value); } catch { throw new HttpError(400, 'A JSON object is required'); }
  if (serialized === undefined) throw new HttpError(400, 'A JSON object is required');
  if (Buffer.byteLength(serialized, 'utf8') > MAX_BODY_BYTES) throw new HttpError(413, 'Skill requests must not exceed 64 KiB');
}
function text(value: unknown, label: string, maximum: number, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > maximum || (!allowEmpty && !value.trim())) {
    throw new HttpError(400, `${label} must be ${allowEmpty ? '0' : '1'}-${maximum} characters`);
  }
  // This is a declaration format, not an execution sandbox. Reject explicit code
  // containers/template markers; all accepted text still stays inert and untrusted.
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|```|<\s*\/?\s*script\b|javascript\s*:|\{\{|\}\}|\$\{|<%|%>|^\s*#!/im.test(value)) {
    throw new HttpError(400, `${label} must contain declarative text, not scripts or executable templates`);
  }
  return value;
}
export function skillId(value: unknown): string {
  // Canonical UUID text; preserve the declared source text rather than resolving it.
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new HttpError(400, 'A valid UUID is required');
  }
  return value;
}
export function positiveInteger(value: unknown, label = 'revision', maximum = MAX_INT): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > maximum) {
    throw new HttpError(400, `${label} must be an integer from 1 to ${maximum}`);
  }
  return value;
}
export function parseDocument(value: unknown): SkillDocument {
  const input = fields(value, DOCUMENT_FIELDS);
  const document = Object.fromEntries(DOCUMENT_FIELDS.map(key => {
    const entries = input[key];
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > 16) {
      throw new HttpError(400, `${key} requires 1-16 declarative text entries`);
    }
    return [key, Object.freeze(entries.map(entry => text(entry, key, 512)))];
  })) as unknown as SkillDocument;
  if (Buffer.byteLength(JSON.stringify(document), 'utf8') > MAX_DOCUMENT_BYTES) throw new HttpError(400, 'Skill document must not exceed 48 KiB');
  return Object.freeze(document);
}
export function parseContent(value: unknown): SkillContent {
  const input = fields(value, ['name', 'description', 'document']);
  return { name: text(input.name, 'name', 120), description: text(input.description, 'description', 1000, true), document: parseDocument(input.document) };
}
export function parseEdit(value: unknown): SkillContent & { revision: number } {
  const input = fields(value, ['revision', 'name', 'description', 'document']);
  return { revision: positiveInteger(input.revision), ...parseContent({ name: input.name, description: input.description, document: input.document }) };
}
export function parseRevision(value: unknown): number {
  return positiveInteger(fields(value, ['revision']).revision);
}
export function parsePreference(value: unknown, updating = false) {
  const input = fields(value, updating ? ['name', 'rule', 'revision', 'confirmed'] : ['name', 'rule', 'confirmed']);
  if (input.confirmed !== true) throw new HttpError(400, 'Saving a personal preference requires confirmed: true');
  return {
    name: text(input.name, 'name', 120), rule: text(input.rule, 'rule', 2000),
    ...(updating ? { revision: positiveInteger(input.revision) } : {}),
  };
}
function pageNumber(value: unknown, fallback: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (typeof value === 'string' && /^[1-9][0-9]{0,5}$/.test(value)) return positiveInteger(Number(value), 'pagination value', maximum);
  return positiveInteger(value, 'pagination value', maximum);
}
export function pagination(value: unknown = {}): Pagination {
  const input = fields(value, ['page', 'pageSize']);
  return { page: pageNumber(input.page, 1, 100_000), pageSize: pageNumber(input.pageSize, 20, 100) };
}
export function skillListOptions(value: unknown = {}): SkillListOptions {
  const input = fields(value, ['page', 'pageSize', 'archived']);
  const archived = input.archived ?? 'exclude';
  if (archived !== 'exclude' && archived !== 'include' && archived !== 'only') throw new HttpError(400, 'archived must be exclude, include or only');
  return { ...pagination({ page: input.page, pageSize: input.pageSize }), archived };
}

/** Only call on the fixed, already validated package shape. Arrays retain order;
 * object keys are sorted recursively; JSON.stringify supplies string escaping. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    return '{' + Object.keys(row).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(row[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}
function packageDigest(value: Omit<SkillPackage, 'digest'>): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}
function packagePayload(value: unknown): Omit<SkillPackage, 'digest'> {
  const input = fields(value, ['format', 'schemaVersion', 'source', 'skill', 'digest']);
  if (input.format !== 'personal-skill' || input.schemaVersion !== 1) throw new HttpError(400, 'Unsupported Skill package format or schema version');
  const source = fields(input.source, ['skillId', 'versionId', 'versionNumber']);
  return {
    format: 'personal-skill', schemaVersion: 1,
    source: { skillId: skillId(source.skillId), versionId: skillId(source.versionId), versionNumber: positiveInteger(source.versionNumber, 'versionNumber') },
    skill: parseContent(input.skill),
  };
}
export function parsePackage(value: unknown): SkillPackage {
  const payload = packagePayload(value);
  const digest = (value as Record<string, unknown>).digest;
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) || digest !== packageDigest(payload)) {
    throw new HttpError(400, 'Skill package digest does not match its declared content');
  }
  const result = { ...payload, digest };
  assertBodySize(result);
  return result;
}
export function makePackage(source: SkillPackage['source'], skill: SkillContent): SkillPackage {
  const payload = packagePayload({ format: 'personal-skill', schemaVersion: 1, source, skill });
  return parsePackage({ ...payload, digest: packageDigest(payload) });
}
