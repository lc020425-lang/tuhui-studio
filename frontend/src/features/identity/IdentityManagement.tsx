import { InvitationManagement } from './InvitationManagement';
import { MemberManagement, type MemberManagementProps } from './MemberManagement';

/** Optional combined surface for Main's admin tab; no routing or authorization guard is installed here. */
export function IdentityManagement(props: MemberManagementProps) {
  return <><MemberManagement {...props} /><InvitationManagement /></>;
}
