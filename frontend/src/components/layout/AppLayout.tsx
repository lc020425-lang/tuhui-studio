import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  ChevronRight,
  LayoutDashboard,
  Users,
  Key,
  BookOpen,
  Film,
  FileImage,
  Images,
  Network,
  Menu,
  Megaphone,
  PanelsTopLeft,
  Plus,
  ScanSearch,
  Settings,
  Sparkles,
  FolderKanban,
  LibraryBig,
  Globe2,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { getPublicSiteConfig } from '../../api';
import type { UserPermissions } from '../../api';
import {
  THEME_DEFINITIONS,
  useAdminStore,
  useGenerateStore,
  useThemeStore,
  useUserStore,
} from '../../store';
import { ThemeModeControl } from './ThemeModeControl';
import { UserAccountPanel } from './UserAccountPanel';
import { OverlayPortal } from '../common/OverlayPortal';
import { useDialogFocus } from '../../hooks/useDialogFocus';

const navItems = [
  { to: '/create', icon: Sparkles, label: '创作 Agent', description: '五阶段商品图创作', permission: 'canUseWorkspace', color: '#5b66f2', soft: '#eff0ff' },
  { to: '/projects', icon: FolderKanban, label: '产品项目', description: 'SKU 与平台方案', permission: 'canUseWorkspace', color: '#1f7a68', soft: '#eaf8f4' },
  { to: '/asset-library', icon: LibraryBig, label: '资产', description: '素材与生成图片', permission: 'canUseWorkspace', color: '#7c5ac7', soft: '#f3edff' },
  { to: '/workspace', icon: Wand2, label: '快速生图', description: '兼容原有生成流程', permission: 'canUseWorkspace', color: '#2563eb', soft: '#eaf2ff' },
  { to: '/canvas', icon: Network, label: '画布', description: '无限画布与 AI 编排', permission: 'canUseWorkspace', color: '#0f9f83', soft: '#e6f8f4' },
  { to: '/video', icon: Film, label: 'AI 视频', description: '视频生成与管理', permission: 'canUseWorkspace', color: '#db2777', soft: '#fcecf4' },
  { to: '/product-tools', icon: ScanSearch, label: '产品工具', description: '商品图分析处理', permission: 'canUseProductTools', color: '#b7791f', soft: '#fff7df' },
  { to: '/product-suite', icon: PanelsTopLeft, label: '电商视觉工坊', description: 'Agent 主图与详情图', permission: 'canUseProductSuite', color: '#7c3aed', soft: '#f3edff' },
  { to: '/gallery', icon: Images, label: '画廊', description: '查看与整理作品', permission: 'canUseGallery', color: '#16805c', soft: '#e9f7f1' },
] satisfies Array<{
  to: string;
  icon: React.ElementType;
  label: string;
  description: string;
  permission: keyof UserPermissions;
  color: string;
  soft: string;
}>;

const adminNavItems = [
  { tab: 'overview', label: '数据概览', icon: LayoutDashboard },
  { tab: 'accounts', label: '账户消耗', icon: Users },
  { tab: 'providers', label: 'API 配置', icon: Key },
  { tab: 'prompt-library', label: '提示词库', icon: BookOpen },
  { tab: 'logs', label: '生成日志', icon: FileImage },
  { tab: 'agent', label: 'Agent 与 Skill', icon: PanelsTopLeft },
  { tab: 'settings', label: '站点设置', icon: Settings },
] as const;

const taskStatusLabel = {
  draft: '待配置',
  generating: '生成中',
  completed: '已完成',
  partial: '部分完成',
  failed: '失败',
} as const;

const pageTitles: Record<string, string> = {
  '/create': '创作 Agent',
  '/projects': '产品项目',
  '/asset-library': '资产',
  '/workspace': '快速生图',
  '/canvas': '画布',
  '/video': 'AI 视频',
  '/product-tools': '产品工具',
  '/product-suite': '主图 + 子图',
  '/gallery': '画廊',
};

export function AppLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const [siteConfig, setSiteConfig] = useState<Record<string, string>>({});
  const [announcementOpen, setAnnouncementOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const sidebarBrandRef = useRef<HTMLDivElement>(null);
  const topbarRef = useRef<HTMLDivElement>(null);
  const { theme, mode, setTheme } = useThemeStore();
  const permissions = useUserStore(state => state.permissions);
  const userId = useUserStore(state => state.userId);
  const isAdmin = useAdminStore(state => Boolean(state.token));
  const tasks = useGenerateStore(state => state.tasks);
  const activeTaskId = useGenerateStore(state => state.activeTaskId);
  const createTask = useGenerateStore(state => state.createTask);
  const switchTask = useGenerateStore(state => state.switchTask);
  const deleteTask = useGenerateStore(state => state.deleteTask);
  const siteName = siteConfig.site_name || 'AI 绘图';
  const siteDescription = siteConfig.site_desc || '智能视觉创作平台';
  const isWorkspace = location.pathname === '/workspace' || location.pathname === '/create';
  const mobileNavRef = useDialogFocus<HTMLElement>(mobileNavOpen, () => setMobileNavOpen(false));
  const announcementRef = useDialogFocus<HTMLDivElement>(announcementOpen, () => setAnnouncementOpen(false));

  useEffect(() => {
    let disposed = false;
    getPublicSiteConfig()
      .then(config => {
        if (!disposed) setSiteConfig(config);
      })
      .catch(() => {});
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    if (!userId || siteConfig.announcement_enabled !== 'true') return;
    const title = siteConfig.announcement_title?.trim();
    const content = siteConfig.announcement_content?.trim();
    const revision = siteConfig.announcement_revision?.trim();
    if (!title || !content || !revision) return;
    const storageKey = `ai-draw:announcement:snooze:${userId}`;
    try {
      const record = JSON.parse(localStorage.getItem(storageKey) || '{}') as { revision?: string; until?: number };
      if (record.revision === revision && typeof record.until === 'number' && record.until > Date.now()) return;
    } catch {
      localStorage.removeItem(storageKey);
    }
    setAnnouncementOpen(true);
  }, [siteConfig, userId]);

  const snoozeAnnouncement = () => {
    if (userId && siteConfig.announcement_revision) {
      localStorage.setItem(`ai-draw:announcement:snooze:${userId}`, JSON.stringify({
        revision: siteConfig.announcement_revision,
        until: Date.now() + 7 * 24 * 60 * 60 * 1000,
      }));
    }
    setAnnouncementOpen(false);
  };

  useEffect(() => {
    setMobileNavOpen(false);
  }, [location.pathname]);

  useLayoutEffect(() => {
    const sidebarBrand = sidebarBrandRef.current;
    const topbar = topbarRef.current;
    if (!sidebarBrand || !topbar) return;

    const syncHeaderTrack = () => {
      const sharedHeight = Math.max(sidebarBrand.scrollHeight, topbar.scrollHeight);
      document.documentElement.style.setProperty('--app-header-track-height', `${sharedHeight}px`);
    };

    syncHeaderTrack();
    const observer = new ResizeObserver(syncHeaderTrack);
    observer.observe(sidebarBrand);
    observer.observe(topbar);
    window.addEventListener('resize', syncHeaderTrack);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', syncHeaderTrack);
      document.documentElement.style.removeProperty('--app-header-track-height');
    };
  }, [siteName, siteDescription]);

  const createNewTask = () => {
    createTask();
    navigate('/create');
    setMobileNavOpen(false);
  };

  const openTask = (taskId: string) => {
    switchTask(taskId);
    navigate('/create');
    setMobileNavOpen(false);
  };

  const confirmDeleteTask = (taskId: string, taskName: string) => {
    if (!window.confirm(`确定删除“${taskName}”吗？此操作无法撤销。`)) return;
    deleteTask(taskId);
  };

  return (
    <div className="ai-app-shell app-shell-premium flex h-[100dvh] min-h-0 overflow-hidden" data-accent={theme} data-mode={mode}>
      <div className="app-shell-grid" aria-hidden="true" />
      <header className="fixed inset-x-0 top-0 z-40 flex h-14 items-center justify-between border-b px-3 md:hidden">
        <button
          type="button"
          onClick={() => setMobileNavOpen(true)}
          className="app-icon-button"
          aria-label="打开导航"
          title="打开导航"
        >
          <Menu size={19} />
        </button>
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary text-white">
            <Wand2 size={16} />
          </span>
          <span className="truncate text-sm font-semibold">{siteName}</span>
        </div>
        <div className="app-mobile-account"><UserAccountPanel compact /></div>
        <button
          type="button"
          onClick={createNewTask}
          className="app-icon-button"
          aria-label="新建创作"
          title="新建创作"
        >
          <Plus size={19} />
        </button>
      </header>

      <AnimatePresence>
        {mobileNavOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setMobileNavOpen(false)}
            className="fixed inset-0 z-50 bg-black/30 md:hidden"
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
        className={`ai-sidebar fixed inset-y-0 left-0 z-[60] flex h-[100dvh] w-[260px] min-h-0 shrink-0 flex-col overflow-hidden border-r transition-[transform,visibility] duration-200 md:visible md:static md:h-full md:translate-x-0 ${mobileNavOpen ? 'visible translate-x-0' : 'invisible -translate-x-full'}`}
      >
        {/* Refined premium brand header */}
        <div ref={sidebarBrandRef} className="app-header-track flex shrink-0 items-center gap-3 border-b px-5 py-4">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-white shadow-sm">
            <Wand2 size={18} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold tracking-[-0.2px]">{siteName}</div>
            <div className="truncate text-[11px] text-[var(--theme-text-subtle)]">{siteDescription}</div>
          </div>
          <button type="button" onClick={() => setMobileNavOpen(false)} className="app-icon-button md:hidden" aria-label="关闭导航">
            <X size={18} />
          </button>
        </div>

        {/* Primary action — prominent but refined */}
        <div className="shrink-0 px-4 pt-4 pb-2">
          <button
            type="button"
            onClick={createNewTask}
            className="btn-primary w-full justify-center gap-2 text-sm"
          >
            <Plus size={16} />
            <span>新建创作</span>
          </button>
        </div>

        {/* Navigation — clean, editorial */}
        <nav className="min-h-0 shrink overflow-y-auto px-3 pt-2" aria-label="创作工具">
          <div className="px-2 pb-1.5">
            <div className="section-title">创作工具</div>
          </div>
          <div className="space-y-0.5">
            {navItems.filter(item => permissions?.[item.permission]).map(({ to, icon: Icon, label, color, soft }) => (
              <NavLink key={to} to={to}>
                {({ isActive }) => (
                  <div className={`tool-nav-item flex items-center gap-3 px-3 ${isActive ? 'active' : ''}`}>
                    <span
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                      style={mode === 'dark'
                        ? { color: `color-mix(in srgb, ${color} 65%, var(--theme-text))`, background: `color-mix(in srgb, ${color} 14%, var(--theme-panel))` }
                        : { color, background: soft }}
                    >
                      <Icon size={16} />
                    </span>
                    <span className="truncate text-[13.5px] font-medium tracking-[-0.1px]">{label}</span>
                  </div>
                )}
              </NavLink>
            ))}

            {isAdmin && (
              <div className="pt-3 mt-2 border-t border-[var(--theme-border)]">
                <div className="px-2 pb-1.5">
                  <div className="section-title">管理后台</div>
                </div>
                <div className="space-y-0.5 pl-1">
                  <NavLink to="/platform-admin"><div className={`admin-subnav-item flex items-center gap-2.5 px-2.5 text-sm ${location.pathname === '/platform-admin' ? 'active' : ''}`}><Globe2 size={15}/><span>平台管理</span></div></NavLink>
                  {adminNavItems.map(({ tab, label, icon: Icon }) => (
                    <NavLink key={tab} to={`/admin-embedded?tab=${tab}`}>
                      {({ isActive }) => (
                        <div className={`admin-subnav-item flex items-center gap-2.5 px-2.5 text-sm ${isActive && (new URLSearchParams(location.search).get('tab') || 'overview') === tab ? 'active' : ''}`}>
                          <Icon size={15} />
                          <span>{label}</span>
                        </div>
                      )}
                    </NavLink>
                  ))}
                </div>
              </div>
            )}
          </div>
        </nav>

        {/* Recent tasks — refined list */}
        <section className="mt-auto flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-t px-3 pt-4" aria-label="最近任务">
          <div className="mb-2 flex items-center justify-between px-2">
            <div className="section-title mb-0">最近任务</div>
            <span className="text-[10px] tabular-nums text-[var(--theme-text-faint)]">{tasks.length}</span>
          </div>
          <div className="min-h-0 flex-1 space-y-px overflow-y-auto pr-1 text-sm">
            {tasks.length === 0 && (
              <div className="px-2 py-3 text-xs text-[var(--theme-text-faint)]">暂无任务</div>
            )}
            {tasks.map(task => {
              const active = isWorkspace && task.id === activeTaskId;
              const completedCount = task.results.filter(r => r.status === 'completed').length;
              return (
                <div key={task.id} className={`group recent-task-item flex items-center gap-2.5 px-2.5 py-1.5 ${active ? 'active' : ''}`}>
                  <button type="button" onClick={() => openTask(task.id)} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
                    <FileImage size={14} className="shrink-0 opacity-70" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium tracking-[-0.1px]">{task.name}</div>
                      <div className="mt-px text-[10px] text-[var(--theme-text-faint)] tabular-nums">
                        {task.status === 'generating' ? '生成中…' : `${completedCount}/${task.results.length} 已完成`}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => confirmDeleteTask(task.id, task.name)}
                    disabled={task.status === 'generating'}
                    className="task-delete-button opacity-0 group-hover:opacity-100"
                    aria-label={`删除 ${task.name}`}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* Theme controls — minimal & elegant */}
        <div className="shrink-0 border-t px-4 py-3">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-[var(--theme-text-muted)]">色彩</span>
            <div className="flex gap-1.5">
              {THEME_DEFINITIONS.map(option => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setTheme(option.id)}
                  className={`theme-swatch theme-swatch-${option.id} ${option.id === theme ? 'active' : ''}`}
                    aria-label={option.label}
                    aria-pressed={option.id === theme}
                    title={option.label}
                />
              ))}
            </div>
          </div>
          <div className="mt-2 flex items-center justify-between text-[11px]">
            <span className="text-[var(--theme-text-muted)]">亮度</span>
            <ThemeModeControl />
          </div>
        </div>
      </aside>

      <main className="relative flex min-w-0 flex-1 flex-col overflow-auto pt-14 md:pt-0">
        <div ref={topbarRef} className="app-topbar app-header-track sticky top-0 z-20 hidden items-center justify-between border-b px-6 md:flex">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-xs font-medium text-[var(--theme-text-subtle)]">控制台</span>
            <ChevronRight size={14} className="text-[var(--theme-text-faint)]" />
            <h2 className="truncate text-sm font-semibold text-[var(--theme-text)]">{pageTitles[location.pathname] || siteName}</h2>
          </div>
          <div className="flex items-center gap-3 text-xs text-[var(--theme-text-muted)]">
            <span className="hidden items-center gap-1.5 lg:flex"><Activity size={14} />AI 创作工作台</span>
            <span className="h-4 w-px bg-[var(--theme-border)]" aria-hidden="true" />
            <UserAccountPanel compact />
          </div>
        </div>
        <div className="relative z-0 min-h-0 flex-1">
          <Outlet />
        </div>
        <nav className="voz-mobile-nav md:hidden" aria-label="移动端主导航">
          <NavLink to="/create"><Sparkles size={18}/><span>生图</span></NavLink>
          <NavLink to="/asset-library"><LibraryBig size={18}/><span>资产</span></NavLink>
        </nav>
      </main>
      {announcementOpen && (
        <OverlayPortal>
          <div className="announcement-sheet-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setAnnouncementOpen(false); }}>
            <div ref={announcementRef} role="dialog" aria-modal="true" aria-labelledby="announcement-title" tabIndex={-1} className="announcement-sheet">
              <button type="button" className="announcement-sheet-close" onClick={() => setAnnouncementOpen(false)} aria-label="关闭公告"><X size={16} /></button>
              <div className="announcement-sheet-icon"><Megaphone size={22} /></div>
              <p className="announcement-sheet-kicker">今日公告</p>
              <h3 id="announcement-title" className="announcement-sheet-title">{siteConfig.announcement_title || '平台公告'}</h3>
              <div className="announcement-sheet-body">{siteConfig.announcement_content}</div>
              <p className="announcement-sheet-hint">公告更新后会重新提醒</p>
              <div className="announcement-sheet-actions">
                <button type="button" className="announcement-sheet-secondary" onClick={snoozeAnnouncement}>7天内不再提示</button>
                <button type="button" className="announcement-sheet-action" onClick={() => setAnnouncementOpen(false)}>关闭</button>
              </div>
            </div>
          </div>
        </OverlayPortal>
      )}
    </div>
  );
}
