export type ApplicationEdition = 'personal' | 'team';

/** Deployment policy, shared by API and Worker. An invalid value must fail closed. */
export function getApplicationEdition(): ApplicationEdition {
  const value = process.env.APP_EDITION;
  if (value === undefined || value === '') return 'team';
  if (value === 'personal' || value === 'team') return value;
  throw new Error('APP_EDITION must be personal or team');
}

export function isPersonalEdition(): boolean {
  return getApplicationEdition() === 'personal';
}

/** Use exactly the same username/default as seedAdmin, without accepting client input. */
export function getPersonalOwnerUsername(): string {
  const username = process.env.ADMIN_USERNAME || 'admin';
  if (username !== username.trim() || username.length > 64 || /[\u0000-\u001f\u007f]/u.test(username)) {
    throw new Error('Personal edition ADMIN_USERNAME must contain 1 to 64 characters without surrounding whitespace or control characters');
  }
  return username;
}

export function editionAllowsUsername(username: string | undefined): boolean {
  return !isPersonalEdition() || username === getPersonalOwnerUsername();
}

export function applicationProfile(): Record<string, string> {
  const edition = getApplicationEdition();
  const rawTeamName = process.env.TEAM_NAME || '';
  const teamName = rawTeamName.trim() || '我的团队';
  if (teamName.length > 64 || /[\u0000-\u001f\u007f]/u.test(rawTeamName)) {
    throw new Error('TEAM_NAME must contain at most 64 characters without control characters');
  }
  if (edition === 'personal') getPersonalOwnerUsername();
  // This allowlist is public. Do not expose owner usernames or deployment credentials.
  return {
    app_edition: edition,
    edition_label: edition === 'personal' ? '个人版' : '团队版',
    team_name: edition === 'team' ? teamName : '',
  };
}
