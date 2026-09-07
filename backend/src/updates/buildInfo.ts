import { readFileSync, statSync } from 'node:fs';
import { parseBuildInfo, type BuildInfo } from './types';

/** Never infer a published release from package.json or from the updater's journal. */
export function currentBuildInfo(): BuildInfo {
  const unknown: BuildInfo = { version: '0.0.0-dev', revision: 'unknown', builtAt: null, schemaFingerprint: 'unknown', dataEpoch: null };
  const file = process.env.APP_BUILD_INFO_FILE?.trim();
  if (!file) return unknown;
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 4096) return unknown;
    return parseBuildInfo(JSON.parse(readFileSync(file, 'utf8'))) ?? unknown;
  } catch { return unknown; }
}
