import {HandoffManagement} from '../features/identity/HandoffManagement';
import {useUserStore,useAdminStore} from '../store';
import {Button,StudioUiScope} from '../components/studio-ui';
import {MemberManagement} from '../features/identity/MemberManagement';
import {InvitationManagement} from '../features/identity/InvitationManagement';
import styles from './member-admin.module.css';
export function MemberAdminPage({standalone,onBack}:{standalone:boolean;onBack:()=>void}) {
 return <StudioUiScope className={styles.page}>
  <header className={styles.header}><div><p className={styles.eyebrow}>团队协作</p><h1>成员与邀请</h1><p>一个账号，多种角色。私有业务资料仍受权限保护，管理员可以管理所有业务资料。</p></div>{standalone&&<Button variant="secondary" onClick={onBack}>返回管理概览</Button>}</header>
  <div className={styles.card}><MemberManagement onMemberUpdated={member=>{
    if(member.id===useUserStore.getState().userId){useUserStore.getState().logout();useAdminStore.getState().logout();}
  }} /></div>
  <div className={styles.card}><InvitationManagement /></div>
  <div className={styles.card}><HandoffManagement /></div>
 </StudioUiScope>;
}
