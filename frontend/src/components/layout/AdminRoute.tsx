import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAdminStore, useUserStore } from '../../store';

export function AdminRoute() {
  const adminToken = useAdminStore(state => state.token);
  const userToken = useUserStore(state => state.token);
  const location = useLocation();
  if (!adminToken) {
    if (userToken) return <Navigate to="/no-access" replace />;
    const redirect = location.pathname + location.search + location.hash;
    return <Navigate to={`/login?redirect=${encodeURIComponent(redirect)}`} replace />;
  }
  return <Outlet />;
}
