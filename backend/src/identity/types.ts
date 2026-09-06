import { HttpError } from '../utils/httpError';
export const ROLES = ['operator', 'designer', 'reviewer', 'admin'] as const;
export type Role = typeof ROLES[number];
export interface IdentityActor { userId: string; tokenVersion: number }
export function rolesFromRows(rows: readonly {role:string}[]): Role[] { return ROLES.filter(role => rows.some(row => row.role === role)); }
export function parseRoles(value: unknown): Role[] {
  if (!Array.isArray(value) || !value.length || value.length > ROLES.length || new Set(value).size !== value.length || value.some(role => !ROLES.includes(role as Role))) throw new HttpError(400, 'Select one or more valid roles');
  return ROLES.filter(role => value.includes(role));
}
export function objectFields(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new HttpError(400, 'Unsupported request fields');
  return value as Record<string, unknown>;
}
export function validatePassword(value: unknown, admin = false): string {
  if (typeof value !== 'string' || value.length < (admin ? 12 : 8) || Buffer.byteLength(value, 'utf8') > 72 || value === 'admin123456') throw new HttpError(400, admin ? 'Administrator password must contain at least 12 characters (maximum 72 UTF-8 bytes)' : 'Password must contain at least 8 characters (maximum 72 UTF-8 bytes)');
  return value;
}
export function validateUsername(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/.test(value.trim())) throw new HttpError(400, 'Username must contain 3 to 32 letters, numbers, dots, underscores or hyphens');
  return value.trim();
}
