import { isIP } from 'node:net';

export function isLoopbackAddress(address: string | undefined): boolean {
  const normalized = address?.trim().toLowerCase() || '';
  if (normalized === '::1') return true;

  const ipv4 = normalized.startsWith('::ffff:') ? normalized.slice(7) : normalized;
  return isIP(ipv4) === 4 && ipv4.split('.')[0] === '127';
}
