import { Navigate, Outlet } from 'react-router-dom';
import { useUserStore } from '../../store';
/** Parent UserRoute must validate the current canonical account before this gate. */
export function AdminRoute() {
  const isAdmin=useUserStore(state=>state.roles.includes('admin'));
  if(!isAdmin) return <Navigate to="/no-access" replace />;
  return <Outlet />;
}
