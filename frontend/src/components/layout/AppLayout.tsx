import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUpRight,
  BookOpen,
  Bot,
  Brush,
  Film,
  Images,
  LayoutGrid,
  Menu,
  Minimize2,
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
import { getServiceHealth, type UserPermissions } from '../../api';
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
import { CompletionNoticeButton } from './CompletionNoticeButton';

const PromptLibraryDialog = lazy(() => import('../workspace/PromptLibraryDialog').then(module => ({ default: module.PromptLibraryDialog })));
const navItems = [
  { to: '/agent', icon: Bot, label: 'AI 助手', group: 'core', permission: 'canUseWorkspace' },
  { to: '/workspace', icon: LayoutGrid, label: '商品出图', group: 'core', permission: 'canUseWorkspace' },
  { to: '/mask-edit', icon: Brush, label: '蒙版改图', group: 'core', permission: 'canUseWorkspace' },
  { to: '/video', icon: Film, label: 'AI 视频', group: 'core', permission: 'canUseWorkspace' },
  { to: '/gallery', icon: Images, label: '浏览画廊', group: 'utility', permission: 'canUseGallery' },
  { to: '/image-compress', icon: Minimize2, label: '图片压缩', group: 'utility', permission: null },
] satisfies Array<{
  to: string;
  icon: React.ElementType;
  label: string;
  group: 'core' | 'utility';
  permission: keyof UserPermissions | null;
}>;
const mobilePrimaryPaths = ['/agent', '/workspace', '/mask-edit', '/video', '/gallery'] as const;

const pageTitles: Record<string, string> = {
  '/platform-admin': '平台管理',
  '/workspace': '商品出图',
  '/agent': 'AI 助手',
  '/mask-edit': '蒙版改图',
  '/video': 'AI 视频',
  '/image-compress': '图片压缩',
  '/gallery': '浏览画廊',
};

export function AppLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const site = usePublicSiteConfig();
  const siteConfig = site.config;
  const personal = site.profile?.edition === 'personal';
  const labelFor = (item: typeof navItems[number]) => personal && item.to === '/gallery' ? '个人画廊' : item.label;
  const [announcementOpen, setAnnouncementOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [releaseVersion, setReleaseVersion] = useState('');
  const [promptLibraryOpen, setPromptLibraryOpen] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(false);
  const [toolbarSlot, setToolbarSlot] = useState<HTMLDivElement | null>(null);
  const toolbarSlotValue = useMemo(() => ({ element: toolbarSlot }), [toolbarSlot]);
  const mode = useThemeStore(state => state.mode);
  const token = useUserStore(state => state.token);
  const isAdmin = useAdminStore(state => Boolean(state.token));
  const permissions = useUserStore(state => state.permissions);
  const siteName = platformName(siteConfig.site_name);
  const currentNav = navItems.find(item => item.to === location.pathname);
  const currentTitle = currentNav ? labelFor(currentNav) : pageTitles[location.pathname] || siteName;
  const coreNavItems = navItems.filter(item => item.group === 'core' && (!item.permission || permissions?.[item.permission]));
  const utilityNavItems = navItems.filter(item => item.group === 'utility' && (!item.permission || permissions?.[item.permission]));
  const mobileNavRef = useDialogFocus<HTMLElement>(mobileNavOpen, () => setMobileNavOpen(false));
  const runtimeStatus = useRuntimeStatus();
  const quota = useUserStore(state => state.quota);
  const remaining = quota ? Math.min(quota.remaining, quota.site?.remaining ?? quota.remaining) : null;
  const quotaLabel = remaining === null ? '' : quota?.site?.remaining === 0 ? '全站今日额度已用完' : '今日剩余 ' + remaining + ' 次';

  const announcement = readAnnouncement(siteConfig);
  const replayAnnouncement = readAnnouncement(siteConfig, false);

  const announcementRevision = announcement?.revision || '';
  useEffect(() => {
    if (!announcementRevision || announcementSeen(announcementRevision)) return;
    setAnnouncementOpen(true);
  }, [announcementRevision]);

  const closeAnnouncement = () => {
    if (announcement) markAnnouncementSeen(announcement.revision);
    setAnnouncementOpen(false);
  };

  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname]);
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
    <NavLink key={to} to={to} className={({ isActive }) => 'nav-item' + (isActive ? ' active' : '')}>
      <Icon size={16} aria-hidden="true" />
      <span>{labelFor(item)}</span>
    </NavLink>
    );
  };

  return (
    <ApplicationProfileContext.Provider value={site.profile}><div className="app-shell" data-accent="mono" data-mode={mode}>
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
          <BrandLogo size={28} />
          <span className="sidebar-brand-name">{siteName}</span>
          {site.profile
            ? <span className="sidebar-edition-tag" data-edition={site.profile.edition} title={site.profile.teamName || undefined}>{site.profile.label}</span>
            : <button type="button" className="sidebar-edition-tag" data-edition="unknown" onClick={() => void site.reload()} disabled={site.loading} aria-label="重试运行模式">{site.loading ? '读取中' : '未确认'}</button>}
          {releaseVersion && <a className="sidebar-version-tag" href="https://github.com/lc020425-lang/ai-drawing-platform/releases" target="_blank" rel="noreferrer" title="查看 GitHub 版本">v{releaseVersion}</a>}
          <button type="button" onClick={() => setMobileNavOpen(false)} className="icon-btn md:hidden" aria-label="关闭导航">
            <X size={18} />
          </button>
        </div>
        <div className="sidebar-scroll">
          <nav className="sidebar-nav" aria-label="创作工具">
            {coreNavItems.length > 0 && (
              <div className="nav-group">
                <p className="nav-group-label">创作</p>
                {coreNavItems.map(navLink)}
              </div>
            )}
            <div className="nav-group">
              <p className="nav-group-label">工具</p>
              {utilityNavItems.map(navLink)}
              <button type="button" className="nav-item" onClick={() => setPromptLibraryOpen(true)}>
                <BookOpen size={16} aria-hidden="true" />
                <span>提示词</span>
              </button>
              <FloatingCompanion onOpen={() => setMobileNavOpen(false)} />
            </div>
          </nav>
        </div>

        <div className="sidebar-footer">
          {isAdmin && (
            <NavLink to="/admin/dashboard" className="nav-item">
              <ShieldCheck size={16} aria-hidden="true" />
              <span>管理员后台</span>
              <ArrowUpRight size={14} className="nav-item-trailing" aria-hidden="true" />
            </NavLink>
          )}
          <div className="sidebar-appearance">
            <ThemeModeControl />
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
            {quotaLabel && <span className="topbar-chip hidden lg:inline-flex">{quotaLabel}</span>}
            <CompletionNoticeButton />
            <button type="button" className="btn-ghost btn-sm shrink-0" onClick={() => setTasksOpen(true)} aria-haspopup="dialog" aria-expanded={tasksOpen}>我的任务</button>
            <span className="hidden min-[390px]:inline-flex md:hidden"><GlobalImageGenerationStatus status={runtimeStatus} compact /></span>
            <span className="hidden md:inline-flex"><GlobalImageGenerationStatus status={runtimeStatus} /></span>
            <QueueBarTools announcement={replayAnnouncement} onOpenAnnouncement={() => setAnnouncementOpen(true)} />
            <span className="divider-v hidden md:block" aria-hidden="true" />
            <UserAccountPanel compact />
          </div>
        </header>

        <div className="app-content" data-assistant-context>
          <PageToolbarSlotProvider value={toolbarSlotValue}>
            <Outlet />
          </PageToolbarSlotProvider>
        </div>

        <nav className="mobile-tabbar" aria-label="移动端主导航">
          {mobilePrimaryPaths.flatMap(to => navItems.filter(item => item.to === to)).filter(item => !item.permission || permissions?.[item.permission]).map(item => (
            <NavLink key={item.to} to={item.to} className={({ isActive }) => (isActive ? 'active' : '')}><item.icon size={19} /><span>{labelFor(item)}</span></NavLink>
          ))}
        </nav>
      </main>
      <TaskDrawer open={tasksOpen} onClose={() => setTasksOpen(false)} />
      {announcementOpen && replayAnnouncement && (
        <AnnouncementSheet title={replayAnnouncement.title} content={replayAnnouncement.content} onClose={closeAnnouncement} />
      )}
      {promptLibraryOpen && <Suspense fallback={null}><PromptLibraryDialog open={true} onClose={() => setPromptLibraryOpen(false)} onSelect={prompt => {
        const store = useGenerateStore.getState();
        if (store.results.length || store.isGenerating) store.createTask();
        store.setParams({ prompt });
        setPromptLibraryOpen(false);
        navigate('/workspace');
      }} /></Suspense>}
    </div></ApplicationProfileContext.Provider>
  );
}
