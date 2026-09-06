import { Navigate, Outlet } from 'react-router-dom';
import type { UserPermissions } from '../../api';
import { useUserStore } from '../../store';
import { firstAllowedPath } from '../../userPermissions';

export function PermissionRoute({ permission }: { permission: keyof UserPermissions }) {
  const permissions = useUserStore(state => state.permissions);
  if (!permissions?.[permission]) {
    return <Navigate to={firstAllowedPath(permissions)} replace />;
  }
  return <Outlet />;
}

/** Formal assets are available to creators and gallery users; the backend enforces the same union. */
export function AnyPermissionRoute({ permissions: required }: { permissions: readonly (keyof UserPermissions)[] }) {
  const permissions = useUserStore(state => state.permissions);
  if (!required.some(permission => permissions?.[permission])) return <Navigate to={firstAllowedPath(permissions)} replace />;
  return <Outlet />;
}
