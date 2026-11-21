export const CORPORATE_EMAIL_DOMAIN = '@cqyxcy.com';
const corporateEmailPrefixPattern = /^[a-z0-9](?:[a-z0-9_.-]{0,46}[a-z0-9])?$/;

export function normalizeCorporateEmailPrefix(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  return trimmed.endsWith(CORPORATE_EMAIL_DOMAIN)
    ? trimmed.slice(0, -CORPORATE_EMAIL_DOMAIN.length)
    : trimmed;
}

export function isValidCorporateEmailPrefix(prefix: string): boolean {
  return corporateEmailPrefixPattern.test(prefix) && !prefix.includes('..');
}

export function isValidCorporateEmailUsername(username: string): boolean {
  if (!username.endsWith(CORPORATE_EMAIL_DOMAIN)) return false;
  return isValidCorporateEmailPrefix(username.slice(0, -CORPORATE_EMAIL_DOMAIN.length));
}
