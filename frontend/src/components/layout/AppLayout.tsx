import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUpRight,
  BookOpen,
  Command,
  Layers,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  ShieldCheck,
  X,
} from 'lucide-react';
import { lazy, Suspense } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { usePublicSiteConfig } from '../../hooks/usePublicSiteConfig';
import { ApplicationProfileContext } from '../../contexts/ApplicationProfile';
import { platformName } from '../../branding';
import { BrandLogo } from '../common/BrandLogo';
import { AnnouncementSheet } from './AnnouncementSheet';
import { QueueBarTools } from './QueueBarTools';
import { announcementSeen, markAnnouncementSeen, readAnnouncement } from './announcement';
import { getServiceHealth } from '../../api';
import { featureRegistry } from '../../modules';
import {
  useAdminStore,
  useGenerateStore,
  useThemeStore,
  useUserStore,
} from '../../store';
import { ThemeModeControl } from './ThemeModeControl';
import { UserAccountPanel } from './UserAccountPanel';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { GlobalImageGenerationStatus } from './GlobalImageGenerationStatus';
import { useRuntimeStatus } from '../../hooks/useRuntimeStatus';
import { PageToolbarSlotProvider } from './PageToolbar';
import { FloatingCompanion } from './FloatingCompanion';
import { TaskDrawer } from '../../features/tasks/TaskDrawer';
import { StudioCommandPalette } from './StudioCommandPalette';
import { GlobalAssetTray } from './GlobalAssetTray';
import { useAssetTray } from '../../services/assetTray';

const PromptLibraryDialog = lazy(() => import('../workspace/PromptLibraryDialog').then(module => ({ default: module.PromptLibraryDialog })));

export function AppLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const site = usePublicSiteConfig();
  const siteConfig = site.config;
  const personal = site.profile?.edition === 'personal';
  const [announcementOpen, setAnnouncementOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [releaseVersion, setReleaseVersion] = useState('');
  const [promptLibraryOpen, setPromptLibraryOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [trayOpen, setTrayOpen] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(() => {
    try { return localStorage.getItem('tuhui:rail-collapsed') === '1'; } catch { return false; }
  });
  const { items: trayItems } = useAssetTray();
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
  const toolbarSlotValue = useMemo(() => ({ element: toolbarSlot }), [toolbarSlot]);
  const mode = useThemeStore(state => state.mode);
  const token = useUserStore(state => state.token);
  const isAdmin = useAdminStore(state => Boolean(state.token));
  const permissions = useUserStore(state => state.permissions);
  const siteName = platformName(siteConfig.site_name);
  const infiniteCanvasEnabled = siteConfig.infinite_canvas_enabled === 'true';
  const navigationContext = { permissions, personal, canvasEnabled: infiniteCanvasEnabled, isAdmin };
  const navItems = featureRegistry.navigation(navigationContext);
  const mobileNavItems = featureRegistry.navigation(navigationContext, true);
  const currentTitle = featureRegistry.title(location.pathname, siteName, personal);
  const coreNavItems = navItems.filter(item => item.group === 'core');
  const toolNavItems = navItems.filter(item => item.group === 'tools');
  const utilityNavItems = navItems.filter(item => item.group === 'utility');
  const mobileNavRef = useDialogFocus<HTMLElement>(mobileNavOpen, () => setMobileNavOpen(false));
  const runtimeStatus = useRuntimeStatus();
  const quota = useUserStore(state => state.quota);
  const remaining = quota ? Math.min(quota.remaining, quota.site?.remaining ?? quota.remaining) : null;
  const quotaLabel = remaining === null ? '' : quota?.site?.remaining === 0 ? '全站今日额度已用完' : '今日剩余 ' + remaining + ' 次';

  const announcement = readAnnouncement(siteConfig);
  const replayAnnouncement = readAnnouncement(siteConfig, false);

  const announcementRevision = announcement?.revision || '';
  const [prevAnnouncementRev, setPrevAnnouncementRev] = useState('');
  if (announcementRevision && announcementRevision !== prevAnnouncementRev) {
    setPrevAnnouncementRev(announcementRevision);
    if (!announcementSeen(announcementRevision)) setAnnouncementOpen(true);
  }

  const closeAnnouncement = () => {
    if (announcement) markAnnouncementSeen(announcement.revision);
    setAnnouncementOpen(false);
  };

  const [prevPathname, setPrevPathname] = useState(location.pathname);
  if (location.pathname !== prevPathname) {
    setPrevPathname(location.pathname);
    if (mobileNavOpen) setMobileNavOpen(false);
  }

  const toggleRail = () => {
    setRailCollapsed(current => {
      const next = !current;
      try { localStorage.setItem('tuhui:rail-collapsed', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen(v => !v);
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'b') {
        const tag = (event.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        event.preventDefault();
        toggleRail();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    void getServiceHealth(controller.signal)
      .then(health => {
        if (!controller.signal.aborted && typeof health.version === 'string' && /^\d+\.\d+\.\d+$/.test(health.version)) {
          setReleaseVersion(health.version);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [token]);

  const navLink = (item: typeof navItems[number]) => {
    const { to, icon: Icon } = item;
    return (
    <NavLink key={to} to={to} data-rail-label={item.label} className={({ isActive }) => 'nav-item' + (isActive ? ' active' : '')}>
      <Icon size={16} aria-hidden="true" />
      <span>{item.label}</span>
    </NavLink>
    );
  };

  return (
    <ApplicationProfileContext.Provider value={site.profile}><div className={'app-shell' + (railCollapsed ? ' is-rail-collapsed' : '')} data-accent="mono" data-mode={mode}>
      <a href="#main-content" className="skip-link">跳到主要内容</a>

      <AnimatePresence>
        {mobileNavOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setMobileNavOpen(false)}
            className="drawer-backdrop"
            aria-hidden="true"
          />
        )}
      </AnimatePresence>

      <aside
        ref={mobileNavRef}
        tabIndex={-1}
        role={mobileNavOpen ? 'dialog' : undefined}
        aria-modal={mobileNavOpen ? 'true' : undefined}
        aria-label={mobileNavOpen ? '移动导航' : undefined}
        className={'app-sidebar' + (mobileNavOpen ? ' is-open' : '')}
      >
        <div className="sidebar-brand">
          <BrandLogo size={26} />
          <span className="sidebar-brand-name">{siteName}</span>
          <div className="sidebar-brand-meta">
            {site.profile
              ? <span className="sidebar-edition-tag" data-edition={site.profile.edition} title={site.profile.teamName || undefined}>{site.profile.label}</span>
              : <button type="button" className="sidebar-edition-tag" data-edition="unknown" onClick={() => void site.reload()} disabled={site.loading} aria-label="重试运行模式">{site.loading ? '读取中' : '未确认'}</button>}
            {releaseVersion && <a className="sidebar-version-tag" href="https://github.com/lc020425-lang/tuhui-studio/releases" target="_blank" rel="noreferrer" title="查看 GitHub 版本">v{releaseVersion}</a>}
          </div>
          <button
            type="button"
            onClick={toggleRail}
            className="sidebar-rail-toggle hidden md:inline-flex"
            aria-label={railCollapsed ? '展开侧边导航栏' : '收起侧边导航栏为磁吸图标轨'}
            title={railCollapsed ? '展开导航栏 (Ctrl+B)' : '收起为图标轨释放画布视野 (Ctrl+B)'}
          >
            {railCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
          <button type="button" onClick={() => setMobileNavOpen(false)} className="icon-btn md:hidden" aria-label="关闭导航">
            <X size={18} />
          </button>
        </div>
        <div className="sidebar-scroll">
          <nav className="sidebar-nav" aria-label="创作工具">
            {coreNavItems.length > 0 && (
              <div className="nav-group">
                <p className="nav-group-label">核心生图</p>
                {coreNavItems.map(navLink)}
              </div>
            )}
            {toolNavItems.length > 0 && (
              <div className="nav-group">
                <p className="nav-group-label">专业工具</p>
                {toolNavItems.map(navLink)}
              </div>
            )}
            <div className="nav-group">
              <p className="nav-group-label">资产后期</p>
              {utilityNavItems.map(navLink)}
              <button type="button" data-rail-label="提示词" className="nav-item" onClick={() => setPromptLibraryOpen(true)}>
                <BookOpen size={16} aria-hidden="true" />
                <span>提示词</span>
              </button>
            </div>
          </nav>
        </div>

        <div className="sidebar-footer">
          {isAdmin && (
            <NavLink to="/admin/dashboard" className="nav-item sidebar-admin-link">
              <ShieldCheck size={16} aria-hidden="true" />
              <span>管理员后台</span>
              <ArrowUpRight size={14} className="nav-item-trailing" aria-hidden="true" />
            </NavLink>
          )}
          <div className="sidebar-appearance">
            <ThemeModeControl compact />
            <FloatingCompanion compact onOpen={() => setMobileNavOpen(false)} />
          </div>
        </div>
      </aside>

      <main id="main-content" className="app-main">
        <header className="app-topbar">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            className="icon-btn topbar-menu"
            aria-label="打开导航"
            title="打开导航"
          >
            <Menu size={19} />
          </button>
          <h1 className="topbar-title">{currentTitle}</h1>
          <div ref={setToolbarSlot} className="topbar-slot" />
          <div className="topbar-actions">
            <button
              type="button"
              className="topbar-cmd-trigger hidden sm:inline-flex"
              onClick={() => setCommandOpen(true)}
              aria-label="打开全局快速指令面板"
              title="快速跳转工坊、套用创作预设或切换暗房主题 (Ctrl+K)"
            >
              <Command size={12.5} aria-hidden="true" />
              <span className="hidden xl:inline">快速指令</span>
              <kbd className="optical-kbd">⌘K</kbd>
            </button>
            <button
              type="button"
              className={'topbar-tray-btn' + (trayOpen ? ' is-active' : '') + (trayItems.length > 0 ? ' has-items' : '')}
              onClick={() => setTrayOpen(v => !v)}
              aria-expanded={trayOpen}
              aria-label="切换跨工坊中转托盘"
              title="跨工坊素材中转托盘：暂存各模块图片/视频并一键组合流转"
            >
              <Pin size={13} aria-hidden="true" />
              <span className="hidden lg:inline">托盘</span>
              {trayItems.length > 0 && <span className="tabular font-semibold">{trayItems.length}</span>}
            </button>
            {quotaLabel && <span className="topbar-chip hidden lg:inline-flex">{quotaLabel}</span>}
            <button type="button" className="topbar-task-btn" onClick={() => setTasksOpen(true)} aria-haspopup="dialog" aria-expanded={tasksOpen}>
              <Layers size={13} aria-hidden="true" />
              <span>我的任务</span>
            </button>
            <span className="hidden min-[390px]:inline-flex md:hidden"><GlobalImageGenerationStatus status={runtimeStatus} compact /></span>
            <span className="hidden md:inline-flex"><GlobalImageGenerationStatus status={runtimeStatus} /></span>
            <QueueBarTools announcement={replayAnnouncement} onOpenAnnouncement={() => setAnnouncementOpen(true)} />
            <span className="divider-v hidden md:block" aria-hidden="true" />
            <UserAccountPanel compact />
          </div>
        </header>

        <div className="app-body-row">
          <div className="app-content" data-assistant-context>
            <PageToolbarSlotProvider value={toolbarSlotValue}>
              <Outlet />
            </PageToolbarSlotProvider>
          </div>
          <GlobalAssetTray open={trayOpen} canvasEnabled={infiniteCanvasEnabled} onOpenChange={setTrayOpen} />
        </div>

        <nav className="mobile-tabbar" aria-label="移动端主导航">
          {mobileNavItems.map(item => (
            <NavLink key={item.to} to={item.to} className={({ isActive }) => (isActive ? 'active' : '')}><item.icon size={19} /><span>{item.label}</span></NavLink>
          ))}
        </nav>
      </main>
      <TaskDrawer open={tasksOpen} onClose={() => setTasksOpen(false)} />
      <StudioCommandPalette
        open={commandOpen}
        canvasEnabled={infiniteCanvasEnabled}
        onClose={() => setCommandOpen(false)}
        onOpenTasks={() => setTasksOpen(true)}
        onOpenPrompts={() => setPromptLibraryOpen(true)}
      />
      {announcementOpen && replayAnnouncement && (
        <AnnouncementSheet title={replayAnnouncement.title} content={replayAnnouncement.content} onClose={closeAnnouncement} />
      )}
      {promptLibraryOpen && <Suspense fallback={null}><PromptLibraryDialog open={true} onClose={() => setPromptLibraryOpen(false)} onSelect={prompt => {
        const store = useGenerateStore.getState();
        if (store.results.length || store.isGenerating) store.createTask();
        store.setParams({ prompt });
        setPromptLibraryOpen(false);
        navigate('/workspace');
      }} onSelectItem={item => {
        const store = useGenerateStore.getState();
        const validRatios = new Set(['1:1', '3:4', '4:3', '9:16', '16:9']);
        const nextAspect = item.imageSize && validRatios.has(item.imageSize) ? (item.imageSize as '1:1' | '3:4' | '4:3' | '9:16' | '16:9') : undefined;
        const nextCount = typeof item.imageCount === 'number' && [1, 2, 3, 4].includes(item.imageCount) ? (item.imageCount as 1 | 2 | 3 | 4) : undefined;
        if (nextAspect || nextCount) {
          store.setParams({
            ...(nextAspect ? { aspectRatio: nextAspect, customAspectRatio: '' } : {}),
            ...(nextCount ? { count: nextCount } : {}),
          });
        }
      }} /></Suspense>}
    </div></ApplicationProfileContext.Provider>
  );
}
