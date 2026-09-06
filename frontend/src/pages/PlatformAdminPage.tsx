import { ErrorState, StudioUiScope } from '../components/studio-ui';
import { PlatformManager } from '../features/platforms/PlatformManager';
import { usePlatformSession } from '../features/platforms/session';

export function PlatformAdminPage() {
  const session = usePlatformSession();
  if (!session.allowed) return <StudioUiScope><ErrorState title="需要管理员登录" description="请使用当前已验证的管理员账号访问平台规范。" /></StudioUiScope>;
  return <PlatformManager key={session.epoch} session={session} />;
}
