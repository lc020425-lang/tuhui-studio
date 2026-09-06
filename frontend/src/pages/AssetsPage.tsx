import { useRef } from 'react';
import { ErrorState, StudioUiScope } from '../components/studio-ui';
import { useUserStore } from '../store';
import { AssetLibrary } from '../features/assets/AssetLibrary';

export function AssetsPage() {
  const userId = useUserStore(state => state.userId);
  const token = useUserStore(state => state.token);
  const permissions = useUserStore(state => state.permissions);
  const identity = useRef({ userId, token, epoch: 0 });
  if (identity.current.userId !== userId || identity.current.token !== token) {
    identity.current = { userId, token, epoch: identity.current.epoch + 1 };
  }
  if (!userId || !token) return <StudioUiScope><ErrorState title="请先登录" description="正式素材只能由当前登录成员访问。" /></StudioUiScope>;
  if (!permissions?.canUseWorkspace && !permissions?.canUseGallery) return <StudioUiScope><ErrorState title="暂无素材访问权限" description="请联系项目管理员核对账号权限。" /></StudioUiScope>;
  // The numeric key resets all state on identity/token changes without putting tokens in DOM or storage.
  return <AssetLibrary key={identity.current.epoch} actor={{ userId, token }} canUseGallery={Boolean(permissions?.canUseGallery)} />;
}
