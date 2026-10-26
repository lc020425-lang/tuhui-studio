import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AppLayout } from './components/layout/AppLayout';
import { AdminRoute } from './components/layout/AdminRoute';
import { UserRoute } from './components/layout/UserRoute';
import { PermissionRoute } from './components/layout/PermissionRoute';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { useAdminStore, useUserStore } from './store';
import { ThemeRuntime } from './theme/ThemeRuntime';
import { firstAllowedPath } from './userPermissions';

// 懒加载页面：首屏只加载工作台，画廊/管理后台(含 recharts)按需加载
const WorkspacePage  = lazy(() => import('./pages/WorkspacePage').then(m => ({ default: m.WorkspacePage })));
const AgentPage      = lazy(() => import('./pages/AgentPage').then(m => ({ default: m.AgentPage })));
const MaskEditPage   = lazy(() => import('./pages/MaskEditPage').then(m => ({ default: m.MaskEditPage })));
const ImageCompressPage = lazy(() => import('./pages/ImageCompressPage').then(m => ({ default: m.ImageCompressPage })));
const VideoPage      = lazy(() => import('./pages/VideoPage').then(m => ({ default: m.VideoPage })));
const GalleryPage    = lazy(() => import('./pages/GalleryPage').then(m => ({ default: m.GalleryPage })));
const AdminDashboard = lazy(() => import('./pages/AdminDashboard').then(m => ({ default: m.AdminDashboard })));
const PlatformAdminPage = lazy(() => import('./pages/PlatformAdminPage').then(m => ({ default: m.PlatformAdminPage })));
const UserLoginPage  = lazy(() => import('./pages/UserLoginPage').then(m => ({ default: m.UserLoginPage })));
const NoAccessPage   = lazy(() => import('./pages/NoAccessPage').then(m => ({ default: m.NoAccessPage })));


function EmbeddedAdminRoute({ children }: { children?: React.ReactNode }) {
  const isAdmin = useAdminStore(state => Boolean(state.token));
  return isAdmin ? (children || <Navigate to="/admin/dashboard" replace />) : <Navigate to="/workspace" replace />;
}

function PageLoader() {
  return (
    <div role="status" aria-label="页面加载中" className="flex items-center justify-center min-h-[100dvh]">
      <div className="h-12 w-12 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
    </div>
  );
}

function DefaultUserPage() {
  const permissions = useUserStore(state => state.permissions);
  return <Navigate to={firstAllowedPath(permissions)} replace />;
}

export default function App() {
  const location = useLocation();
  const routeKey = `${location.pathname}${location.search}${location.hash}`;

  return (
    <>
      <ThemeRuntime />
      <ErrorBoundary resetKey={routeKey}>
        <Suspense fallback={<PageLoader />}>
          <Routes>
          <Route path="/login" element={<UserLoginPage />} />

          {/* Authenticated user application */}
          <Route element={<UserRoute />}>
            <Route element={<AppLayout />}>
              <Route index element={<DefaultUserPage />} />
              <Route path="/image-chat/*" element={<DefaultUserPage />} />
              <Route path="/canvas/*" element={<DefaultUserPage />} />
              <Route path="/asset-library/*" element={<DefaultUserPage />} />
              <Route path="/inspiration/*" element={<DefaultUserPage />} />
              <Route element={<PermissionRoute permission="canUseWorkspace" />}>
              <Route path="/workspace" element={<WorkspacePage />} />
              <Route path="/agent" element={<AgentPage />} />
              <Route path="/mask-edit" element={<MaskEditPage />} />

              <Route path="/video" element={<VideoPage />} />
              </Route>
              <Route path="/image-compress" element={<ImageCompressPage />} />
              <Route path="/product-suite" element={<Navigate to="/image-compress" replace />} />
              <Route element={<PermissionRoute permission="canUseGallery" />}>
                <Route path="/gallery" element={<GalleryPage />} />
              </Route>
              <Route path="/admin-embedded" element={<Navigate to="/admin/dashboard" replace />} />
              <Route path="/platform-admin" element={<EmbeddedAdminRoute><PlatformAdminPage /></EmbeddedAdminRoute>} />
              <Route path="/no-access" element={<NoAccessPage />} />
            </Route>
          </Route>

          {/* Admin */}
          <Route path="/admin/login" element={<Navigate to="/login?redirect=/admin/dashboard" replace />} />
          <Route path="/admin/*" element={<AdminRoute />}>
            <Route index element={<Navigate to="/admin/dashboard" replace />} />
            <Route path="dashboard" element={<AdminDashboard />} />
          </Route>

          <Route path="*" element={<Navigate to="/workspace" replace />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </>
  );
}
