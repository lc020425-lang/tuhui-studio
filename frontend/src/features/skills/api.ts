import { api } from '../../api';
import type { ArchiveFilter, Page, Preference, PreferenceInput, SkillContent, SkillDetail, SkillPackage, SkillSnapshot, SkillSummary } from './types';
import { assertBodySize, validId, validRevision, validateContent, validatePackage, validatePreference } from './validation';

const path = (id: string) => { validId(id); return `/skills/${encodeURIComponent(id)}`; };
const preferencePath = (id: string) => { validId(id); return `/skills/preferences/${encodeURIComponent(id)}`; };
const json = (signal: AbortSignal) => ({ signal, headers: { 'Content-Type': 'application/json' } });
const revisionBody = (revision: number) => { validRevision(revision); return { revision }; };
export async function listSkills(page: number, archived: ArchiveFilter, signal: AbortSignal): Promise<Page<SkillSummary>> {
  return (await api.get<Page<SkillSummary>>('/skills', { params: { page, pageSize: 20, archived }, signal })).data;
}
export async function getSkill(id: string, signal: AbortSignal): Promise<SkillDetail> {
  return (await api.get<SkillDetail>(path(id), { signal })).data;
}
export async function createSkill(content: SkillContent, signal: AbortSignal): Promise<SkillDetail> {
  validateContent(content); assertBodySize(content);
  return (await api.post<SkillDetail>('/skills', content, json(signal))).data;
}
export async function updateSkill(id: string, revision: number, content: SkillContent, signal: AbortSignal): Promise<SkillDetail> {
  validateContent(content); const body = { ...content, ...revisionBody(revision) }; assertBodySize(body);
  return (await api.patch<SkillDetail>(path(id), body, json(signal))).data;
}
export async function archiveSkill(id: string, revision: number, signal: AbortSignal): Promise<SkillDetail> {
  return (await api.delete<SkillDetail>(path(id), { ...json(signal), data: revisionBody(revision) })).data;
}
export async function restoreSkill(id: string, revision: number, signal: AbortSignal): Promise<SkillDetail> {
  return (await api.post<SkillDetail>(`${path(id)}/restore`, revisionBody(revision), json(signal))).data;
}
export async function listVersions(id: string, page: number, signal: AbortSignal): Promise<Page<SkillSnapshot>> {
  return (await api.get<Page<SkillSnapshot>>(`${path(id)}/versions`, { params: { page, pageSize: 20 }, signal })).data;
}
export async function getVersion(id: string, versionId: string, signal: AbortSignal): Promise<SkillSnapshot> {
  validId(versionId); return (await api.get<SkillSnapshot>(`${path(id)}/versions/${encodeURIComponent(versionId)}`, { signal })).data;
}
export async function exportSkill(id: string, versionId: string, signal: AbortSignal): Promise<SkillPackage> {
  validId(versionId); return (await api.get<SkillPackage>(`${path(id)}/export`, { params: { versionId }, signal })).data;
}
export async function importSkill(value: SkillPackage, signal: AbortSignal): Promise<SkillDetail> {
  validatePackage(value); return (await api.post<SkillDetail>('/skills/imports', value, json(signal))).data;
}
export async function listPreferences(page: number, signal: AbortSignal): Promise<Page<Preference>> {
  return (await api.get<Page<Preference>>('/skills/preferences', { params: { page, pageSize: 20 }, signal })).data;
}
export async function getPreference(id: string, signal: AbortSignal): Promise<Preference> {
  return (await api.get<Preference>(preferencePath(id), { signal })).data;
}
export async function createPreference(value: PreferenceInput, signal: AbortSignal): Promise<Preference> {
  validatePreference(value); return (await api.post<Preference>('/skills/preferences', value, json(signal))).data;
}
export async function updatePreference(id: string, revision: number, value: PreferenceInput, signal: AbortSignal): Promise<Preference> {
  const body = { ...value, ...revisionBody(revision) }; validatePreference(body, true);
  return (await api.patch<Preference>(preferencePath(id), body, json(signal))).data;
}
export async function deletePreference(id: string, revision: number, signal: AbortSignal): Promise<void> {
  await api.delete(preferencePath(id), { ...json(signal), data: revisionBody(revision) });
}
