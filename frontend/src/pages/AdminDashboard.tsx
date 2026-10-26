import { useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate, useSearchParams } from 'react-router-dom';
import { Activity, ArrowUpRight, BookOpen, Bot, ChevronRight, GitBranch, Image, Key, LogOut, Settings, Users } from 'lucide-react';
import { useAdminStore, useThemeStore, useUserStore } from '../store';
import { BrandLogo } from '../components/common/BrandLogo';
import { platformName } from '../branding';
import { ApplicationProfileContext } from '../contexts/ApplicationProfile';
import { usePublicSiteConfig } from '../hooks/usePublicSiteConfig';
import { ApplicationEditionBadge } from '../components/common/ApplicationEditionBadge';
import { ThemeModeControl } from '../components/layout/ThemeModeControl';
import { UserAccountPanel } from '../components/layout/UserAccountPanel';
import { AccountsTab } from '../components/admin/AccountsTab';
import { ProvidersTab } from '../components/admin/ProvidersTab';
import { PromptLibraryTab } from '../components/admin/PromptLibraryTab';
import { LogsTab } from '../components/admin/LogsTab';
import { SettingsTab } from '../components/admin/SettingsTab';
import { OperationsTab } from '../components/admin/OperationsTab';
import { TeamSkillsTab } from '../components/admin/TeamSkillsTab';
import { UpdatesTab, useUpdatesStatus, VersionBadge } from '../components/admin/UpdatesTab';

// Retain the public helper exports for callers; implementation belongs to API configuration.
export { providerBelongsToGroup } from '../components/admin/providerModels';
export type { ProviderRow, MediaModelGroup } from '../components/admin/providerModels';

type Tab = 'operations' | 'accounts' | 'providers' | 'skills' | 'prompt-library' | 'logs' | 'settings' | 'updates';
const navItems: { id: Tab; label: string; icon: React.ElementType }[] = [
  { id: 'operations', label: '运维看板', icon: Activity },
  { id: 'accounts', label: '账户消耗', icon: Users },
  { id: 'providers', label: 'API 配置', icon: Key },
  { id: 'skills', label: '团队 Skill', icon: Bot },
  { id: 'prompt-library', label: '提示词库', icon: BookOpen },
  { id: 'logs', label: '生成日志', icon: Image },
  { id: 'settings', label: '站点设置', icon: Settings },
  { id: 'updates', label: '版本管理', icon: GitBranch },
];
const navGroups: { label: string; items: Tab[] }[] = [
  { label: '工作概览', items: ['operations', 'accounts', 'logs'] },
  { label: '创作配置', items: ['providers', 'skills', 'prompt-library'] },
  { label: '系统', items: ['settings', 'updates'] },
];
const isTab = (value: string | null): value is Tab => navItems.some(item => item.id === value);

/** Navigation/layout only. Each tab owns its requests, drafts, loading and retry UI. */
export function AdminDashboard({ embedded = false }: { embedded?: boolean }) {
  const site = usePublicSiteConfig();
  const personal = site.profile?.edition === 'personal';
  const labelFor = (item: typeof navItems[number]) => personal && item.id === 'skills' ? '创作 Skill' : item.label;
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab');
  const tab: Tab = isTab(requestedTab) ? requestedTab : 'operations';
  const updates = useUpdatesStatus(tab === 'updates');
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

  return <ApplicationProfileContext.Provider value={site.profile}><div className={'admin-shell admin-redesign' + (embedded ? ' admin-shell-embedded' : '')} data-mode={mode}>
    <aside className="admin-sidebar">
      <div className="admin-brand">
        <BrandLogo size={36} />
        <div><strong>{platformName(site.config.site_name)}</strong><span>{personal ? '个人管理后台' : '管理后台'}</span></div>
      </div>
      <ApplicationEditionBadge profile={site.profile} loading={site.loading} error={site.error} onRetry={() => void site.reload()} />
      <nav ref={navRef} className="admin-nav" aria-label="后台导航">
        {navGroups.map(group => <div className="admin-nav-group" key={group.label}>
          <p className="admin-nav-label">{group.label}</p>
          {group.items.map(id => {
            const item = navItems.find(candidate => candidate.id === id)!;
            const Icon = item.icon;
            return <button key={id} type="button" onClick={() => setTab(id)}
              aria-current={tab === id ? 'page' : undefined}
              className={'admin-nav-item' + (tab === id ? ' active' : '')}>
              <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
              <span>{labelFor(item)}</span>
              {tab === id && <ChevronRight size={14} className="admin-nav-indicator" aria-hidden="true" />}
            </button>;
          })}
        </div>)}
      </nav>
      <div className="admin-sidebar-footer">
        <VersionBadge controller={updates} onOpen={() => setTab('updates')} />
        <NavLink to="/workspace" className="admin-workspace-return">
          <span>返回创作工作台</span><ArrowUpRight size={15} aria-hidden="true" />
        </NavLink>
        <div className="admin-sidebar-theme">
          <ThemeModeControl />
        </div>
        <div className="admin-account">
          <span className="admin-avatar">{username?.slice(0, 1).toUpperCase() || 'A'}</span>
          <div><strong>{username || '管理员'}</strong><span>管理员账户</span></div>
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
        {visited.has('operations') && <div className="admin-tab-view" data-admin-tab="operations" hidden={tab !== 'operations'}><OperationsTab active={tab === 'operations'} /></div>}
        {visited.has('accounts') && <div className="admin-tab-view" data-admin-tab="accounts" hidden={tab !== 'accounts'}><AccountsTab active={tab === 'accounts'} /></div>}
        {visited.has('providers') && <div className="admin-tab-view" data-admin-tab="providers" hidden={tab !== 'providers'}><ProvidersTab /></div>}
        {visited.has('skills') && <div className="admin-tab-view" data-admin-tab="skills" hidden={tab !== 'skills'}><TeamSkillsTab /></div>}
        {visited.has('prompt-library') && <div className="admin-tab-view" data-admin-tab="prompt-library" hidden={tab !== 'prompt-library'}><PromptLibraryTab /></div>}
        {visited.has('logs') && <div className="admin-tab-view" data-admin-tab="logs" hidden={tab !== 'logs'}><LogsTab active={tab === 'logs'} /></div>}
        {visited.has('settings') && <div className="admin-tab-view" data-admin-tab="settings" hidden={tab !== 'settings'}><SettingsTab /></div>}
        {visited.has('updates') && <div className="admin-tab-view" data-admin-tab="updates" hidden={tab !== 'updates'}><UpdatesTab controller={updates} active={tab === 'updates'} /></div>}
      </div>
    </main>
  </div></ApplicationProfileContext.Provider>;
}
