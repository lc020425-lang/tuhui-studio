import { ErrorState, StudioUiScope } from '../components/studio-ui';
import { SkillsLibrary } from '../features/skills/SkillsLibrary';
import { useSkillsSession } from '../features/skills/session';

/** Main mounts this under authenticated modern routing, outside legacy dark shells. */
export function SkillsPage() {
  const session = useSkillsSession();
  if (!session.userId || !session.token) return <StudioUiScope><ErrorState title="请先登录" description="个人技能和长期偏好只能由当前登录成员访问。" /></StudioUiScope>;
  return <SkillsLibrary key={session.epoch} actor={{ ...session, userId: session.userId, token: session.token }} />;
}
