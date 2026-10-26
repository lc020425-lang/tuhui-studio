import { UserRound, Users } from 'lucide-react';
import type { ApplicationProfile } from '../../contexts/ApplicationProfile';

export function ApplicationEditionBadge({ profile, loading, error, onRetry }: {
  profile: ApplicationProfile | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
}) {
  const Icon = profile?.edition === 'personal' ? UserRound : Users;
  return <div className="application-edition" data-edition={profile?.edition || 'unknown'} aria-label="应用运行模式">
    <div className="application-edition-heading">
      <Icon size={14} aria-hidden="true" />
      <span>{profile?.label || (loading ? '模式读取中' : '模式未确认')}</span>
      {profile?.edition === 'team' && <strong title={profile.teamName}>{profile.teamName}</strong>}
    </div>
    {error && <div className="application-edition-error" role="note">
      <span>{error}{profile ? '，显示上次结果' : ''}</span>
      <button type="button" onClick={onRetry} disabled={loading} aria-label="重试运行模式">{loading ? '读取中…' : '重试'}</button>
    </div>}
  </div>;
}
