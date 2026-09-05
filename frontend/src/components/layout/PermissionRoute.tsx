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
