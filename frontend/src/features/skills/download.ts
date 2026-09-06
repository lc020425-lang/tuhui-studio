import type { SkillPackage, SkillSnapshot } from './types';
import type { SkillsRequest, SkillsScope } from './session';
import { SkillInputError, validatePackage } from './validation';

/** Never follow a DTO URL. Export only a server-returned, explicitly selected
 * snapshot; revoke on download tick or synchronous session invalidation. */
export function downloadPackage(value: SkillPackage, selected: SkillSnapshot, request: SkillsRequest, scope: SkillsScope): void {
  if (!request.current()) return;
  validatePackage(value);
  if (value.source.skillId !== selected.skillId || value.source.versionId !== selected.id || value.source.versionNumber !== selected.number) {
    throw new SkillInputError('导出版本与所选版本不一致，请重新读取后导出。');
  }
  const blob = new Blob([JSON.stringify(value)], { type: 'application/json;charset=utf-8' });
  if (!request.current()) return;
  const url = URL.createObjectURL(blob); const anchor = document.createElement('a');
  let released = false; let timer: ReturnType<typeof setTimeout> | undefined;
  let untrack = () => {};
  const release = () => { if (released) return; released = true; if (timer) clearTimeout(timer); anchor.remove(); URL.revokeObjectURL(url); untrack(); };
  untrack = scope.trackCleanup(release);
  try {
    if (!request.current()) { release(); return; }
    anchor.href = url; anchor.download = `技能-${value.source.skillId}-版本-${value.source.versionNumber}.json`;
    anchor.hidden = true; document.body.appendChild(anchor); anchor.click();
  } catch (error) { release(); throw error; }
  finally { anchor.remove(); if (!released) timer = setTimeout(release, 0); }
}
