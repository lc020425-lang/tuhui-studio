import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { BookOpen, Aperture, ChevronDown, Clapperboard, FolderKanban, Globe2, Images, LayoutDashboard, Menu, ScanSearch, Shapes, Sparkles, Wand2 } from 'lucide-react';
import type { UserPermissions } from '../../api';
import { Button, Drawer, StudioUiScope } from '../studio-ui';
import { getMobileNavigation, getStudioNavigation, type StudioNavIcon } from './navigation';
import styles from './studio-shell.module.css';

const icons = { create: Sparkles, quick: Wand2, canvas: Aperture, projects: FolderKanban, assets: Images, skills: BookOpen, video: Clapperboard, tools: ScanSearch, suite: Shapes, gallery: Images, admin: LayoutDashboard, platform: Globe2 } satisfies Record<StudioNavIcon, typeof Sparkles>;
const adminSections = [
  ['overview', '数据概览'], ['members', '成员与邀请'], ['accounts', '消耗与额度'], ['providers', '模型配置'],
  ['prompt-library', '提示词库'], ['logs', '生成记录'], ['agent', 'Agent 与 Skill'], ['settings', '站点设置'],
  ['updates', '版本更新'],
] as const;
export interface StudioShellProps {
  siteName: string; title: string; username: string;
  permissions: UserPermissions | null; isAdmin: boolean; children: ReactNode;
  status?: ReactNode; accountControls?: ReactNode; secondaryControls?: ReactNode;
  legacySurface?: boolean; contentRef?: Ref<HTMLElement>;
}

export function StudioShell({ siteName, title, username, permissions, isAdmin, children, status, accountControls, secondaryControls, legacySurface=false, contentRef }: StudioShellProps) {
  const shellElement = useRef<HTMLDivElement>(null);
  const headerElement = useRef<HTMLElement>(null);
  const mobileElement = useRef<HTMLElement>(null);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const location = useLocation();
  const groups = getStudioNavigation(permissions, isAdmin);
  const mobile = getMobileNavigation(permissions);
  useEffect(() => { setNavigationOpen(false); }, [location.key]);
  useLayoutEffect(() => {
    const measure = () => {
      const header = headerElement.current?.getBoundingClientRect().height || 0;
      const mobileHeight = mobileElement.current?.getBoundingClientRect().height || 0;
      if (header > 0) shellElement.current?.style.setProperty('--app-header-track-height', Math.ceil(header + mobileHeight) + 'px');
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (headerElement.current) observer?.observe(headerElement.current);
    if (mobileElement.current) observer?.observe(mobileElement.current);
    window.addEventListener('resize', measure);
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure); };
  }, [mobile.length]);
  const navigation = (label: string) => <nav className={styles.navigation} aria-label={label}>
    {groups.map(group => {
      const links = group.items.map(item => {
        const Icon = icons[item.icon];
        return <div key={item.to}><NavLink to={item.to} aria-current={item.icon === 'admin' ? 'location' : undefined} onClick={() => setNavigationOpen(false)}
          className={({isActive}) => `${styles.navLink} ${isActive ? styles.active : ''}`}>
          <Icon size={18} aria-hidden="true" /><span>{item.label}</span>
        </NavLink>
          {item.icon === 'admin' && isAdmin && location.pathname === '/admin-embedded' && <nav className={styles.adminSubnav} aria-label="管理功能">
            {adminSections.map(([tab, label]) => {
              const active = (new URLSearchParams(location.search).get('tab') || 'overview') === tab;
              return <Link key={tab} to={'/admin-embedded?tab=' + tab} onClick={() => setNavigationOpen(false)} aria-current={active ? 'page' : undefined} className={active ? styles.subActive : undefined}>{label}</Link>;
            })}
          </nav>}
        </div>;
      });
      return group.secondary
        ? <details key={group.label} className={styles.secondaryGroup}><summary>{group.label}<ChevronDown size={14} aria-hidden="true" /></summary><div>{links}</div></details>
        : <section key={group.label} className={styles.navGroup}><h2>{group.label}</h2>{links}</section>;
    })}
  </nav>;
  return <StudioUiScope ref={shellElement} className={styles.shell}>
    <a className={styles.skipLink} href="#studio-content">跳到页面内容</a>
    <aside className={styles.sidebar}>
      <div className={styles.brand}><span className={styles.brandMark}><Shapes size={20} aria-hidden="true" /></span><div><strong>{siteName}</strong><small>产品视觉工作台</small></div></div>
      {navigation('主要导航')}
      <div className={styles.sidebarFooter}><span className={styles.avatar} aria-hidden="true">{username.slice(0,1).toUpperCase()}</span><div><strong>{username}</strong><small>{isAdmin ? '管理员' : '团队成员'}</small></div></div>
    </aside>
    <div className={styles.workspace}>
      <header ref={headerElement} className={styles.topbar}>
        <Button variant="ghost" size="icon" aria-label="打开导航" className={styles.mobileMenu} onClick={() => setNavigationOpen(true)}><Menu size={20} /></Button>
        <div className={styles.pageHeading}><span>工作台</span><h1>{title}</h1></div>
        <div className={styles.topbarActions}>{status}<div className={styles.secondaryControls}>{secondaryControls}</div>{accountControls}</div>
      </header>
      <main ref={contentRef} id="studio-content" tabIndex={-1} className={styles.content} aria-label={title}>
        <div className={`${styles.page} ${legacySurface ? `${styles.legacySurface} ai-app-shell` : ''}`}>{children}</div>
      </main>
    </div>
    {mobile.length > 0 && <nav ref={mobileElement} className={styles.mobilePrimary} aria-label="手机主要入口">{mobile.map(item => {
      const Icon = icons[item.icon];
      return <NavLink key={item.to} to={item.to} className={({isActive}) => `${styles.mobileLink} ${isActive ? styles.mobileActive : ''}`}><Icon size={20} aria-hidden="true"/><span>{item.label}</span></NavLink>;
    })}</nav>}
    <Drawer open={navigationOpen} onOpenChange={setNavigationOpen} title="工作台导航" description={`${username} · ${isAdmin ? '管理员' : '团队成员'}，按工作任务进入已授权的模块。`}>{navigation('移动导航')}<div className={styles.mobileUtilities}>{secondaryControls}</div></Drawer>
  </StudioUiScope>;
}
