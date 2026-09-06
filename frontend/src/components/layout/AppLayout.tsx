import { useEffect, useRef, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Clock3, Palette, Plus, Trash2 } from 'lucide-react';
import { getPublicSiteConfig } from '../../api';
import { useAdminStore, useGenerateStore, useThemeStore, useUserStore } from '../../store';
import { Button, Dialog, Popover } from '../studio-ui';
import { StudioShell } from '../studio-shell/StudioShell';
import { RuntimeStatusSummary } from '../studio-shell/RuntimeStatusSummary';
import { ThemeModeControl } from './ThemeModeControl';
import { UserAccountPanel } from './UserAccountPanel';
import styles from './app-layout.module.css';

const titles: Record<string,string> = {
  '/skills':'我的 Skill', '/create':'创作 Agent', '/projects':'产品项目', '/asset-library':'资产库', '/workspace':'快速生图',
  '/canvas':'精修画布', '/video':'AI 视频', '/product-tools':'产品工具', '/product-suite':'电商视觉工坊',
  '/gallery':'历史画廊', '/platform-admin':'平台管理', '/admin-embedded':'管理后台', '/no-access':'无访问权限',
};
const newSurfaces = new Set(['/create','/projects','/asset-library','/platform-admin','/skills']);
const taskLabels = { draft:'待配置', generating:'生成中', completed:'已完成', partial:'部分完成', failed:'失败' } as const;

export function AppLayout() {
  const location=useLocation(); const navigate=useNavigate();
  const permissions=useUserStore(state=>state.permissions);
  const userId=useUserStore(state=>state.userId);
  const username=useUserStore(state=>state.username)||'当前账户';
  const isAdmin=useAdminStore(state=>Boolean(state.token));
  const tasks=useGenerateStore(state=>state.tasks);
  const switchTask=useGenerateStore(state=>state.switchTask);
  const createTask=useGenerateStore(state=>state.createTask);
  const deleteTask=useGenerateStore(state=>state.deleteTask);
  const [site,setSite]=useState<Record<string,string>>({});
  const [announcementOpen,setAnnouncementOpen]=useState(false);
  const [historyOpen,setHistoryOpen]=useState(false);
  const historyReturnFocus=useRef<HTMLElement|null>(null);
  const mainContentRef=useRef<HTMLElement|null>(null);
  const [deleteTarget,setDeleteTarget]=useState<{id:string;name:string}|null>(null);
  const mode=useThemeStore(state=>state.mode);
  useEffect(()=>{let disposed=false; getPublicSiteConfig().then(value=>{if(!disposed)setSite(value);}).catch(()=>{});return()=>{disposed=true;};},[]);
  useEffect(()=>{
    setAnnouncementOpen(false); setHistoryOpen(false); setDeleteTarget(null);
    if(!userId||site.announcement_enabled!=='true'||!site.announcement_title?.trim()||!site.announcement_content?.trim()||!site.announcement_revision?.trim())return;
    try {
      const record: unknown=JSON.parse(localStorage.getItem(`ai-draw:announcement:snooze:${userId}`)||'{}');
      if(record&&typeof record==='object'&&'revision'in record&&'until'in record&&record.revision===site.announcement_revision&&typeof record.until==='number'&&record.until>Date.now())return;
    } catch { /* An invalid local preference must not delete other user data. */ }
    setAnnouncementOpen(true);
  },[site,userId]);
  const snooze=()=>{
    if(userId&&site.announcement_revision){try{localStorage.setItem(`ai-draw:announcement:snooze:${userId}`,JSON.stringify({revision:site.announcement_revision,until:Date.now()+7*86400000}));}catch{/* closing remains possible when browser storage is unavailable */}}
    setAnnouncementOpen(false);
  };
  const selectTask=(id:string)=>{switchTask(id);setHistoryOpen(false);navigate('/workspace');};
  return <StudioShell siteName={site.site_name||'产品视觉工作台'} title={titles[location.pathname]||'工作台'} username={username}
    permissions={permissions} isAdmin={isAdmin} contentRef={mainContentRef} legacySurface={!newSurfaces.has(location.pathname) && !(location.pathname==='/admin-embedded' && new URLSearchParams(location.search).get('tab')==='members')}
    status={<RuntimeStatusSummary/>}
    accountControls={<div className={styles.account}><UserAccountPanel compact/></div>}
    secondaryControls={<>
      {permissions?.canUseWorkspace&&<Button variant="ghost" size="icon" aria-label="快速生图草稿" onClick={event=>{historyReturnFocus.current=event.currentTarget;setHistoryOpen(true);}}><Clock3 size={18}/></Button>}
      <Popover label="兼容页面显示" align="end" trigger={<Button variant="ghost" size="icon" aria-label="兼容页面显示设置"><Palette size={18}/></Button>}
        content={<div className={styles.displayOptions}><p>新的创作界面使用统一浅色规范；以下设置保留给原有画布、图库和管理页面。</p><ThemeModeControl/><small>当前：{mode==='dark'?'夜间':'浅色'}</small></div>}/>
    </>}>
    <Outlet/>
    <Dialog open={announcementOpen} returnFocusRef={mainContentRef} onOpenChange={setAnnouncementOpen} title={site.announcement_title||'平台公告'}
      description="站点公告更新后会重新提醒。" footer={<><Button variant="secondary" onClick={snooze}>7 天内不再提示</Button><Button onClick={()=>setAnnouncementOpen(false)}>关闭</Button></>}>
      <div className={styles.announcement}>{site.announcement_content}</div>
    </Dialog>
    <Dialog open={historyOpen} returnFocusRef={historyReturnFocus} onOpenChange={setHistoryOpen} title="快速生图草稿" description="这些是当前账户在本机保存的快速生图任务，不是创作 Agent 方案。"
      footer={<Button onClick={()=>{createTask();setHistoryOpen(false);navigate('/workspace');}}><Plus size={16}/>新建快速生图草稿</Button>}>
      <ul className={styles.taskList}>{tasks.map(task=><li key={task.id}><button className={styles.taskChoice} onClick={()=>selectTask(task.id)}><strong>{task.name}</strong><span>{task.results.length?taskLabels[task.status]:'待配置'} · {task.results.length} 张记录</span></button><Button variant="ghost" size="icon" aria-label={`删除草稿 ${task.name}`} onClick={()=>setDeleteTarget({id:task.id,name:task.name})}><Trash2 size={16}/></Button></li>)}</ul>
    </Dialog>
    <Dialog open={Boolean(deleteTarget)} onOpenChange={open=>{if(!open)setDeleteTarget(null);}} title="删除本机草稿？" description="不会删除服务端生成图片；此操作只移除当前账户的浏览器草稿。"
      footer={<><Button variant="secondary" onClick={()=>setDeleteTarget(null)}>取消</Button><Button variant="danger" onClick={()=>{if(deleteTarget)deleteTask(deleteTarget.id);setDeleteTarget(null);}}>删除草稿</Button></>}><p>{deleteTarget?.name}</p></Dialog>
  </StudioShell>;
}
