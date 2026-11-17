import type { UserPermissions } from './core/auth/contracts';
import { featureRegistry } from './modules';

export function firstAllowedPath(permissions: UserPermissions | null): string {
  return featureRegistry.defaultPath(permissions);
}
