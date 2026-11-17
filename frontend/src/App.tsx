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

import { featureRegistry } from './modules';

// Compile lazy wrappers once; navigating or reading metadata never eagerly loads pages.
const pages = featureRegistry.entries.map(entry => ({ ...entry, Page: lazy(entry.load) }));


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
          {pages.filter(entry => entry.layout === 'standalone').map(({ id, path, Page }) => (
            <Route key={id} path={path} element={<Page />} />
          ))}

          {/* Authenticated user application */}
          <Route element={<UserRoute />}>
            <Route element={<AppLayout />}>
              <Route index element={<DefaultUserPage />} />
              {pages.filter(entry => entry.layout === 'application').map(({ id, path, access, Page }) => {
                if (access.session === 'user' && access.permission) {
                  return <Route key={id} element={<PermissionRoute permission={access.permission} />}>
                    <Route path={path} element={<Page />} />
                  </Route>;
                }
                return <Route key={id} path={path} element={access.session === 'user-and-admin'
                  ? <EmbeddedAdminRoute><Page /></EmbeddedAdminRoute> : <Page />} />;
              })}
              <Route path="/product-suite" element={<Navigate to="/image-compress" replace />} />
              <Route path="/admin-embedded" element={<Navigate to="/admin/dashboard" replace />} />
            </Route>
          </Route>

          {/* Admin */}
          <Route path="/admin/login" element={<Navigate to="/login?redirect=/admin/dashboard" replace />} />
          <Route path="/admin/*" element={<AdminRoute />}>
            <Route index element={<Navigate to="/admin/dashboard" replace />} />
            {pages.filter(entry => entry.layout === 'admin').map(({ id, path, Page }) => (
              <Route key={id} path={path.slice('/admin/'.length)} element={<Page />} />
            ))}
          </Route>

          <Route path="*" element={<Navigate to="/workspace" replace />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </>
  );
}
