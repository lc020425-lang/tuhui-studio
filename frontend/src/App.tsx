import { lazy, Suspense, useLayoutEffect } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import { AppLayout } from './components/layout/AppLayout';
import { AdminRoute } from './components/layout/AdminRoute';
import { UserRoute } from './components/layout/UserRoute';
import { AnyPermissionRoute, PermissionRoute } from './components/layout/PermissionRoute';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { THEME_DEFINITIONS, useAdminStore, useThemeStore, useUserStore } from './store';
import type { ThemeDefinition, ThemeId, ThemeMode } from './store';
import { firstAllowedPath } from './userPermissions';

// 懒加载页面：首屏只加载工作台，画廊/管理后台(含 recharts)按需加载
const WorkspacePage  = lazy(() => import('./pages/WorkspacePage').then(m => ({ default: m.WorkspacePage })));
const CreateStudioPage = lazy(() => import('./pages/CreateStudioPage').then(m => ({ default: m.CreateStudioPage })));
const ProjectsPage = lazy(() => import('./pages/ProjectsPage').then(m => ({ default: m.ProjectsPage })));
const AssetsPage = lazy(() => import('./pages/AssetsPage').then(m => ({ default: m.AssetsPage })));
const CanvasPage     = lazy(() => import('./pages/CanvasPage').then(m => ({ default: m.CanvasPage })));
const VideoPage      = lazy(() => import('./pages/VideoPage').then(m => ({ default: m.VideoPage })));
const ProductToolsPage = lazy(() => import('./pages/ProductToolsPage').then(m => ({ default: m.ProductToolsPage })));
const ProductSuitePage = lazy(() => import('./pages/ProductSuitePage').then(m => ({ default: m.ProductSuitePage })));
const GalleryPage    = lazy(() => import('./pages/GalleryPage').then(m => ({ default: m.GalleryPage })));
const AdminDashboard = lazy(() => import('./pages/AdminDashboard').then(m => ({ default: m.AdminDashboard })));
const PlatformAdminPage = lazy(() => import('./pages/PlatformAdminPage').then(m => ({ default: m.PlatformAdminPage })));
const EmbeddedAdminDashboard = lazy(() => import('./pages/AdminDashboard').then(m => ({ default: () => <m.AdminDashboard embedded /> })));
const SkillsPage=lazy(()=>import('./pages/SkillsPage').then(m=>({default:m.SkillsPage})));
const JoinPage = lazy(() => import('./pages/JoinPage').then(m => ({ default: m.JoinPage })));
const UserLoginPage  = lazy(() => import('./pages/UserLoginPage').then(m => ({ default: m.UserLoginPage })));
const NoAccessPage   = lazy(() => import('./pages/NoAccessPage').then(m => ({ default: m.NoAccessPage })));

function EmbeddedAdminRoute({ children }: { children?: React.ReactNode }) {
  const isAdmin = useAdminStore(state => Boolean(state.token));
  return isAdmin ? (children || <EmbeddedAdminDashboard />) : <Navigate to="/create" replace />;
}

function PageLoader() {
  return (
    <div role="status" aria-label="页面加载中" className="flex items-center justify-center min-h-screen">
      <div className="h-12 w-12 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
    </div>
  );
}

function DefaultUserPage() {
  const permissions = useUserStore(state => state.permissions);
  return <Navigate to={firstAllowedPath(permissions)} replace />;
}

const LIGHT_ACCENTS: Record<ThemeId, Pick<ThemeDefinition, 'primary' | 'primarySoft' | 'dark' | 'glow'>> = {
  teal: { primary: '#2563eb', primarySoft: '#4f86f7', dark: '#1d4ed8', glow: 'rgba(37,99,235,0.16)' },
  amber: { primary: '#16805c', primarySoft: '#2f9b75', dark: '#0f6245', glow: 'rgba(22,128,92,0.15)' },
  rose: { primary: '#c63f6f', primarySoft: '#dc6b94', dark: '#9e2f57', glow: 'rgba(198,63,111,0.15)' },
  indigo: { primary: '#6750a4', primarySoft: '#8268c4', dark: '#4f3c82', glow: 'rgba(103,80,164,0.15)' },
};

const hexToRgbChannels = (hex: string) => {
  const value = hex.replace('#', '');
  const normalized = value.length === 3 ? value.split('').map(channel => channel.repeat(2)).join('') : value;
  const number = Number.parseInt(normalized, 16);
  return `${number >> 16} ${(number >> 8) & 255} ${number & 255}`;
};

function getActiveTheme(theme: ThemeId, mode: ThemeMode): ThemeDefinition {
  const darkTheme = THEME_DEFINITIONS.find(item => item.id === theme) || THEME_DEFINITIONS[0];
  if (mode === 'dark') return {
    ...darkTheme,
    text: '#f7f8fa',
    textSoft: '#e3e7ec',
    textMuted: '#b3bdc8',
    textSubtle: '#929daa',
    textFaint: '#7c8794',
  };
  return {
    ...darkTheme,
    surface: '#f3f5f7',
    panel: '#ffffff',
    panelStrong: '#f8fafc',
    border: '#e3e7ed',
    text: '#111827',
    textSoft: '#273244',
    textMuted: '#586474',
    textSubtle: '#6f7c8c',
    textFaint: '#84909e',
    accent: '#f59e0b',
    ...LIGHT_ACCENTS[theme],
  };
}

function ThemeRuntime() {
  const theme = useThemeStore(state => state.theme);
  const mode = useThemeStore(state => state.mode);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const activeTheme = getActiveTheme(theme, mode);
    root.dataset.theme = theme;
    root.dataset.colorMode = mode;
    root.style.colorScheme = mode;
    root.style.backgroundColor = activeTheme.surface;

    const colors = {
      surface: activeTheme.surface,
      panel: activeTheme.panel,
      'panel-strong': activeTheme.panelStrong,
      border: activeTheme.border,
      text: activeTheme.text,
      'text-soft': activeTheme.textSoft,
      'text-muted': activeTheme.textMuted,
      'text-subtle': activeTheme.textSubtle,
      'text-faint': activeTheme.textFaint,
      primary: activeTheme.primary,
      'primary-soft': activeTheme.primarySoft,
      accent: activeTheme.accent,
      dark: activeTheme.dark,
    };
    Object.entries(colors).forEach(([name, value]) => {
      root.style.setProperty(`--theme-${name}`, value);
      if (value.startsWith('#')) root.style.setProperty(`--theme-${name}-rgb`, hexToRgbChannels(value));
    });
    root.style.setProperty('--theme-glow', activeTheme.glow);
  }, [mode, theme]);

  return null;
}

export default function App() {
  return (
    <>
      <ThemeRuntime />
      <ErrorBoundary>
        <Suspense fallback={<PageLoader />}>
          <Routes>
          <Route path="/login" element={<UserLoginPage />} />
          <Route path="/join" element={<JoinPage />} />

          {/* Authenticated user application */}
          <Route element={<UserRoute />}>
            <Route element={<AppLayout />}>
              <Route index element={<DefaultUserPage />} />
              <Route element={<PermissionRoute permission="canUseWorkspace" />}>
                <Route path="/create" element={<CreateStudioPage />} />
                <Route path="/projects" element={<ProjectsPage />} />
                <Route path="/workspace" element={<WorkspacePage />} />
                <Route path="/canvas" element={<CanvasPage />} />
                <Route path="/video" element={<VideoPage />} />
              </Route>
              <Route element={<PermissionRoute permission="canUseProductTools" />}>
                <Route path="/product-tools" element={<ProductToolsPage />} />
              </Route>
              <Route element={<PermissionRoute permission="canUseProductSuite" />}>
                <Route path="/product-suite" element={<ProductSuitePage />} />
              </Route>
              <Route element={<AnyPermissionRoute permissions={['canUseWorkspace', 'canUseGallery']} />}>
                <Route path="/asset-library" element={<AssetsPage />} />
              </Route>
              <Route element={<PermissionRoute permission="canUseGallery" />}>
                <Route path="/gallery" element={<GalleryPage />} />
              </Route>
              <Route path="/skills" element={<SkillsPage />} />
              <Route path="/admin-embedded" element={<EmbeddedAdminRoute />} />
              <Route path="/platform-admin" element={<EmbeddedAdminRoute><PlatformAdminPage /></EmbeddedAdminRoute>} />
              <Route path="/no-access" element={<NoAccessPage />} />
            </Route>
          </Route>

          {/* Admin */}
          <Route path="/admin/login" element={<Navigate to="/login?redirect=/admin/dashboard" replace />} />
          <Route element={<UserRoute />}>
          <Route path="/admin/*" element={<AdminRoute />}>
            <Route index element={<Navigate to="/admin/dashboard" replace />} />
            <Route path="dashboard" element={<AdminDashboard />} />
          </Route>

          </Route>

          <Route path="*" element={<Navigate to="/workspace" replace />} />
          </Routes>
        </Suspense>
      </ErrorBoundary>
    </>
  );
}
