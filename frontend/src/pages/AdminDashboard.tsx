import { useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate, useSearchParams } from 'react-router-dom';
import { Activity, ArrowUpRight, BookOpen, Bot, ChevronRight, Code2, Gauge, GitBranch, Key, LoaderCircle, LogOut, PanelLeftClose, PanelLeftOpen, Settings, Users } from 'lucide-react';
import { useAdminStore, useThemeStore, useUserStore } from '../store';
import { BrandLogo } from '../components/common/BrandLogo';
import { platformName } from '../branding';
import { ApplicationProfileContext } from '../contexts/ApplicationProfile';
import { usePublicSiteConfig } from '../hooks/usePublicSiteConfig';
import '../components/common/ApplicationEditionBadge';
import { ThemeModeControl } from '../components/layout/ThemeModeControl';
import { UserAccountPanel } from '../components/layout/UserAccountPanel';
import { AccountsTab } from '../components/admin/AccountsTab';
import { ProvidersTab } from '../components/admin/ProvidersTab';
import { PromptLibraryTab } from '../components/admin/PromptLibraryTab';
import { LogsTab } from '../components/admin/LogsTab';
import { SettingsTab } from '../components/admin/SettingsTab';
import { OperationsTab } from '../components/admin/OperationsTab';
import { TeamSkillsTab } from '../components/admin/TeamSkillsTab';
import { useUpdatesStatus } from '../components/admin/UpdatesTab';
import { ApiEndpointInfoModal, useRepoUpdateController, VersionUpdateModal } from '../components/admin/VersionUpdateModal';

// Retain the public helper exports for callers; implementation belongs to API configuration.
export { providerBelongsToGroup } from '../components/admin/providerModels';
export type { ProviderRow, MediaModelGroup } from '../components/admin/providerModels';

type Tab = 'operations' | 'providers' | 'accounts' | 'logs' | 'skills' | 'prompt-library' | 'settings';
const navItems: { id: Tab; label: string; icon: React.ElementType }[] = [
  { id: 'operations', label: '运维看板', icon: Activity },
  { id: 'providers', label: 'API 配置', icon: Key },
  { id: 'accounts', label: '账户管理', icon: Users },
  { id: 'logs', label: '监控与日志', icon: Gauge },
  { id: 'skills', label: '团队 Skill', icon: Bot },
  { id: 'prompt-library', label: '提示词库', icon: BookOpen },
  { id: 'settings', label: '站点设置', icon: Settings },
];
const navGroups: { label: string; items: Tab[] }[] = [
  { label: '工作概览', items: ['operations', 'providers', 'accounts', 'logs'] },
  { label: '创作配置', items: ['skills', 'prompt-library'] },
  { label: '系统', items: ['settings'] },
];
const isTab = (value: string | null): value is Tab => navItems.some(item => item.id === value);

/** Navigation/layout only. Each tab owns its requests, drafts, loading and retry UI. */
export function AdminDashboard({ embedded = false }: { embedded?: boolean }) {
  const site = usePublicSiteConfig();
  const personal = site.profile?.edition === 'personal';
  const labelFor = (item: typeof navItems[number]) => personal && item.id === 'skills' ? '创作 Skill' : item.label;
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const logsSubView: 'logs' | 'monitor' = requestedTab === 'monitor' ? 'monitor' : 'logs';
  const tab: Tab = requestedTab === 'monitor' ? 'logs' : isTab(requestedTab) ? requestedTab : 'operations';
  const repoUpdate = useRepoUpdateController(false);
  const updates = useUpdatesStatus(repoUpdate.modalOpen);
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [pendingApprovalCount, setPendingApprovalCount] = useState(0);

  // Legacy ?tab=updates links open the unified version update modal instead of a separate page.
  const { setModalOpen: setRepoModalOpen } = repoUpdate;
  useEffect(() => {
    if (requestedTab === 'updates') {
      setRepoModalOpen(true);
    }
  }, [requestedTab, setRepoModalOpen]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try { return window.localStorage.getItem('chatgpt2api_admin_sidebar_collapsed') === '1'; } catch { return false; }
  });
  const toggleSidebar = () => {
    setSidebarCollapsed(prev => {
      const next = !prev;
      try { window.localStorage.setItem('chatgpt2api_admin_sidebar_collapsed', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  };
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (nav && active && nav.scrollWidth > nav.clientWidth) {
      nav.scrollLeft = active.offsetLeft - nav.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2;
    }
  }, [tab]);
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set([tab]));
  // Keep visited tabs mounted: unsaved forms and post-delete cleanup handles survive navigation.
  // Business tabs fetch on first visit; the sidebar shares the lightweight version status read.
  // Unmounting the dashboard invalidates all lanes.
  if (!visited.has(tab)) setVisited(current => new Set([...current, tab]));
  const { username, logout } = useAdminStore();
  const logoutUser = useUserStore(state => state.logout);
  const mode = useThemeStore(state => state.mode);
  const navigate = useNavigate();
  const title = labelFor(navItems.find(item => item.id === tab)!);
  const setTab = (nextTab: Tab) => {
    if (nextTab === tab) return;
    const next = new URLSearchParams(searchParams);
    next.set('tab', nextTab);
    setSearchParams(next);
  };
  const handleLogout = () => {
    logout();
    logoutUser();
    navigate('/login', { replace: true });
  };

  const currentVersionLabel = repoUpdate.repoStatus?.current_tag
    || (updates.status?.current.version ? `v${updates.status.current.version.replace(/^v/, '')}` : 'v1.2.4');
  const hasNewRepoVersion = Boolean(repoUpdate.repoStatus?.update_available);

  return <ApplicationProfileContext.Provider value={site.profile}><div className={'admin-shell admin-redesign chatgpt2api-admin-shell' + (embedded ? ' admin-shell-embedded' : '') + (sidebarCollapsed ? ' admin-sidebar-rail' : '')} data-mode={mode}>
    <aside className="admin-sidebar">
      <div className="admin-brand">
        <BrandLogo size={34} />
        <div className="admin-brand-copy"><strong>{platformName(site.config.site_name)}</strong><span>{personal ? '个人管理后台' : '管理控制台'}</span></div>
      </div>
      <nav ref={navRef} className="admin-nav" aria-label="后台导航">
        {navGroups.map(group => <div className="admin-nav-group" key={group.label}>
          <p className="admin-nav-label">{group.label}</p>
          {group.items.map(id => {
            const item = navItems.find(candidate => candidate.id === id)!;
            const Icon = item.icon;
            return <button key={id} type="button" onClick={() => setTab(id)}
              title={sidebarCollapsed ? labelFor(item) : undefined}
              aria-current={tab === id ? 'page' : undefined}
              className={'admin-nav-item' + (tab === id ? ' active' : '')}>
              <span className="admin-nav-icon-badge" aria-hidden="true">
                <Icon size={16} strokeWidth={1.85} aria-hidden="true" />
              </span>
              <span className="admin-nav-item-label">{labelFor(item)}</span>
              {id === 'accounts' && !personal && pendingApprovalCount > 0 && (
                <span
                  aria-hidden="true"
                  className="ml-auto inline-flex min-w-5 items-center justify-center rounded-full bg-amber-500/20 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-amber-600 dark:text-amber-400"
                >
                  {pendingApprovalCount}
                </span>
              )}
              {tab === id && <ChevronRight size={14} className="admin-nav-indicator" aria-hidden="true" />}
            </button>;
          })}
        </div>)}
      </nav>
      <div className="admin-sidebar-footer">
        <NavLink to="/workspace" className="admin-workspace-return" title="返回创作工作台">
          <span>返回创作工作台</span><ArrowUpRight size={15} aria-hidden="true" />
        </NavLink>
        <div className="admin-sidebar-theme">
          <ThemeModeControl />
        </div>
        <div className="admin-account">
          <span className="admin-avatar">{username?.slice(0, 1).toUpperCase() || 'A'}</span>
          <div className="admin-account-copy"><strong>{username || '管理员'}</strong><span>管理员账户</span></div>
          <button
            type="button"
            onClick={toggleSidebar}
            className="admin-icon-action admin-collapse-btn"
            aria-label={sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
            title={sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
          <button type="button" onClick={handleLogout} className="admin-icon-action danger" aria-label="退出登录" title="退出登录"><LogOut size={16} /></button>
        </div>
      </div>
    </aside>
    <main className="admin-main" id="admin-main-content">
      {!embedded && <header className="admin-topbar">
        <div className="admin-breadcrumb" aria-label="当前位置">
          <span>管理后台</span><ChevronRight size={14} aria-hidden="true" /><strong>{title}</strong>
        </div>
        <div className="admin-topbar-actions">
          <button
            type="button"
            onClick={() => setApiModalOpen(true)}
            className="topbar-admin-pill"
            aria-label="查看接口信息"
            title="查看 API 接口与协议信息"
          >
            <Code2 size={13.5} aria-hidden="true" />
            <span>接口</span>
          </button>
          <button
            type="button"
            onClick={() => repoUpdate.setModalOpen(true)}
            className={'topbar-admin-pill admin-topbar-version-pill' + (hasNewRepoVersion ? ' has-update' : '')}
            aria-label="查看版本更新"
            title={`查看仓库版本更新，当前 ${currentVersionLabel}`}
          >
            {updates.busy || repoUpdate.repoTask?.busy ? (
              <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
            ) : (
              <GitBranch size={13} aria-hidden="true" />
            )}
            <span className="font-mono">{currentVersionLabel}</span>
          </button>
          <NavLink to="/workspace" className="topbar-admin-pill admin-topbar-workspace">
            <span>返回创作工作台</span><ArrowUpRight size={13.5} aria-hidden="true" />
          </NavLink>
          <ThemeModeControl compact />
          <span className="admin-topbar-divider" aria-hidden="true" />
          <UserAccountPanel compact />
          <NavLink to="/workspace" className="admin-icon-action admin-mobile-workspace" aria-label="返回工作台" title="返回工作台"><ArrowUpRight size={17} /></NavLink>
          <button type="button" onClick={handleLogout} className="admin-icon-action admin-mobile-logout danger" aria-label="退出登录" title="退出登录"><LogOut size={17} /></button>
        </div>
      </header>}
      <div className="admin-content">
        {visited.has('operations') && <div className="admin-tab-view" data-admin-tab="operations" hidden={tab !== 'operations'}><OperationsTab active={tab === 'operations'} currentVersion={currentVersionLabel} onPendingApprovalsCountChange={setPendingApprovalCount} onOpenAccounts={() => setTab('accounts')} /></div>}
        {visited.has('providers') && <div className="admin-tab-view" data-admin-tab="providers" hidden={tab !== 'providers'}><ProvidersTab /></div>}
        {visited.has('accounts') && <div className="admin-tab-view" data-admin-tab="accounts" hidden={tab !== 'accounts'}><AccountsTab active={tab === 'accounts'} registerAutoApprove={site.config.register_auto_approve === 'true'} onSiteSaved={() => void site.reload()} onPendingApprovalsCountChange={setPendingApprovalCount} /></div>}
        {visited.has('logs') && <div className="admin-tab-view" data-admin-tab="logs" hidden={tab !== 'logs'}><LogsTab active={tab === 'logs'} view={logsSubView} onViewChange={nextView => {
          const next = new URLSearchParams(searchParams);
          next.set('tab', nextView === 'monitor' ? 'monitor' : 'logs');
          setSearchParams(next);
        }} /></div>}
        {visited.has('skills') && <div className="admin-tab-view" data-admin-tab="skills" hidden={tab !== 'skills'}><TeamSkillsTab /></div>}
        {visited.has('prompt-library') && <div className="admin-tab-view" data-admin-tab="prompt-library" hidden={tab !== 'prompt-library'}><PromptLibraryTab /></div>}
        {visited.has('settings') && <div className="admin-tab-view" data-admin-tab="settings" hidden={tab !== 'settings'}><SettingsTab onSiteSaved={() => void site.reload()} /></div>}
      </div>
      <VersionUpdateModal controller={repoUpdate} hostUpdates={updates} fallbackVersion={currentVersionLabel} />
      <ApiEndpointInfoModal open={apiModalOpen} onClose={() => setApiModalOpen(false)} />
    </main>
  </div></ApplicationProfileContext.Provider>;
}
