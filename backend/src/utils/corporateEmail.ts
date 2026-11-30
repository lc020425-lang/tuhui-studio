const EMAIL_PREFIX_PATTERN = /^[a-z0-9](?:[a-z0-9_.-]{0,46}[a-z0-9])?$/;
const EMAIL_DOMAIN_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isValidEmailDomainWithAt(domainWithAt: string): boolean {
  if (!domainWithAt.startsWith('@') || domainWithAt.length < 4 || domainWithAt.length > 254) return false;
  const labels = domainWithAt.slice(1).split('.');
  return labels.length >= 2 && labels.every(label => EMAIL_DOMAIN_LABEL_PATTERN.test(label));
}

/**
 * Optional email domain restriction for self-registration (e.g. `@example.com` or `example.com`).
 * When unset (default for open-source deployments), any valid standard email address is accepted.
 */
export function configuredRegisterEmailDomain(): string {
  const raw = (process.env.REGISTER_EMAIL_DOMAIN || process.env.ALLOWED_REGISTER_EMAIL_DOMAIN || '').trim().toLowerCase();
  if (!raw) return '';
  const normalized = raw.startsWith('@') ? raw : `@${raw}`;
  return isValidEmailDomainWithAt(normalized) ? normalized : '';
}

export function normalizeCorporateEmailPrefix(raw: string, domain = configuredRegisterEmailDomain()): string {
  const trimmed = raw.trim().toLowerCase();
  return domain && trimmed.endsWith(domain)
    ? trimmed.slice(0, -domain.length)
    : trimmed;
}

export function isValidCorporateEmailPrefix(prefix: string): boolean {
  return EMAIL_PREFIX_PATTERN.test(prefix) && !prefix.includes('..');
}

export function isValidStandardEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  if (normalized.length < 5 || normalized.length > 64) return false;
  const atIndex = normalized.indexOf('@');
  if (atIndex <= 0 || atIndex !== normalized.lastIndexOf('@')) return false;
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex);
  return isValidCorporateEmailPrefix(local) && isValidEmailDomainWithAt(domain);
}

export function isValidEmailUsername(username: string): boolean {
  return isValidStandardEmail(username);
}

export function normalizeEmailUsername(username: string): string {
  return username.includes('@') ? username.toLowerCase() : username;
}

export function emailLocalPart(email: string): string {
  const atIndex = email.indexOf('@');
  return atIndex > 0 ? email.slice(0, atIndex) : email;
}

export function resolveRegistrationEmail(
  rawInput: string,
): { username: string; displayName: string } | { error: string } {
  const domain = configuredRegisterEmailDomain();
  if (domain) {
    const normalizedPrefix = normalizeCorporateEmailPrefix(rawInput, domain);
    if (!isValidCorporateEmailPrefix(normalizedPrefix)) {
      return {
        error: `邮箱前缀仅支持 1-48 位字母、数字、点(.)、下划线(_)和短横线(-)，且需以字母或数字开头和结尾（仅限 ${domain}）`,
      };
    }
    const username = `${normalizedPrefix}${domain}`;
    if (username.length > 64) {
      return { error: '邮箱地址总长度不能超过 64 位' };
    }
    return { username, displayName: normalizedPrefix.slice(0, 40) };
  }

  const normalized = rawInput.trim().toLowerCase();
  if (!isValidStandardEmail(normalized)) {
    return { error: '请输入有效的邮箱地址（如 name@example.com，最长 64 位）' };
  }
  return { username: normalized, displayName: emailLocalPart(normalized).slice(0, 40) };
}
