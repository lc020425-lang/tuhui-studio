import { createContext, useContext } from 'react';

export interface ApplicationProfile {
  edition: 'personal' | 'team';
  label: '个人版' | '团队版';
  teamName: string;
  legacy: boolean;
}

export function readApplicationProfile(config: Record<string, string>): ApplicationProfile {
  const edition = config.app_edition;
  if (edition !== undefined && edition !== 'personal' && edition !== 'team') {
    throw new Error('运行模式响应无效');
  }
  const personal = edition === 'personal';
  return {
    edition: personal ? 'personal' : 'team',
    label: personal ? '个人版' : '团队版',
    teamName: personal ? '' : (config.team_name?.trim() || '我的团队'),
    legacy: edition === undefined,
  };
}

// Public, instance-wide metadata only. Never persist it or use it as authorization.
export const ApplicationProfileContext = createContext<ApplicationProfile | null>(null);
export const useApplicationProfile = () => useContext(ApplicationProfileContext);
