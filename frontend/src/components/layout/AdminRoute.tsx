import { Navigate, Outlet } from 'react-router-dom';
import { useAdminStore } from '../../store';

export function AdminRoute() {
  const isAuthenticated = useAdminStore(s => s.isAuthenticated());
  if (!isAuthenticated) return <Navigate to="/login?redirect=/admin/dashboard" replace />;
  return <Outlet />;
}
