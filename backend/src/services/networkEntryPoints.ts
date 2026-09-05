import { networkInterfaces } from 'node:os';

const DEFAULT_FRONTEND_PORT = 5173;

interface InterfaceAddress {
  address: string;
  family: string | number;
  internal: boolean;
}

export type InterfaceMap = Record<string, InterfaceAddress[] | undefined>;

export interface NetworkEntryPoint {
  url: string;
  source: 'configured' | 'detected';
  address: string | null;
  interfaceName: string | null;
}

export interface EntryPointOptions {
  frontendPort?: number;
  publicAppUrl?: string | undefined;
}

function validPort(value: string): number | null {
  if (!/^\d+$/.test(value)) return null;
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : null;
}

export function frontendPortFromEnvironment(value = process.env.FRONTEND_PORT): number {
  if (!value?.trim()) return DEFAULT_FRONTEND_PORT;
  return validPort(value.trim()) ?? DEFAULT_FRONTEND_PORT;
}

export function validateFrontendPort(value = process.env.FRONTEND_PORT): string | null {
  if (!value?.trim()) return null;
  return validPort(value.trim()) === null
    ? 'FRONTEND_PORT must be an integer between 1 and 65535'
    : null;
}

function isIpv4(value: string): boolean {
  const octets = value.split('.').map(Number);
  return octets.length === 4
    && octets.every(octet => Number.isInteger(octet) && octet >= 0 && octet <= 255);
}

function ipv4Priority(address: string): number {
  const [first, second] = address.split('.').map(Number);
  if (first === 192 && second === 168) return 0;
  if (first === 10) return 1;
  if (first === 172 && second >= 16 && second <= 31) return 2;
  if (first === 100 && second >= 64 && second <= 127) return 3;
  if (first === 169 && second === 254) return 5;
  return 4;
}

function interfacePriority(name: string): number {
  const normalized = name.toLowerCase();
  if (/(docker|hyper-v|vethernet|vmware|virtualbox|wsl|loopback|tailscale|zerotier|vpn|tun|tap|wireguard)/.test(normalized)) {
    return 2;
  }
  if (/(wi-?fi|wireless|wlan|ethernet|^en\d|^eth\d|^eno\d|^ens\d)/.test(normalized)) return 0;
  return 1;
}

function isUsableIpv4(address: string): boolean {
  if (!isIpv4(address)) return false;
  const [first] = address.split('.').map(Number);
  return first !== 0 && first !== 127 && first < 224;
}

function configuredWorkspaceUrl(value: string | undefined): string | null {
  const raw = value?.trim();
  if (!raw) return null;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('PUBLIC_APP_URL must be an absolute HTTP(S) URL');
  }

  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('PUBLIC_APP_URL must be a plain HTTP(S) base URL without credentials, query, or fragment');
  }
  if (url.hostname === '0.0.0.0' || url.hostname === '::') {
    throw new Error('PUBLIC_APP_URL cannot use a wildcard bind address');
  }

  const basePath = url.pathname.replace(/\/+$/, '');
  url.pathname = basePath.endsWith('/workspace') ? basePath : `${basePath}/workspace`;
  return url.toString();
}

export function validatePublicAppUrl(value = process.env.PUBLIC_APP_URL): string | null {
  try {
    configuredWorkspaceUrl(value);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : 'PUBLIC_APP_URL is invalid';
  }
}

export function buildNetworkEntryPoints(
  interfaces: InterfaceMap,
  options: EntryPointOptions = {},
): NetworkEntryPoint[] {
  const configuredUrl = configuredWorkspaceUrl(options.publicAppUrl);
  if (configuredUrl) {
    return [{
      url: configuredUrl,
      source: 'configured',
      address: null,
      interfaceName: null,
    }];
  }

  const frontendPort = options.frontendPort ?? frontendPortFromEnvironment();
  const candidates = Object.entries(interfaces)
    .flatMap(([interfaceName, entries]) => (entries || []).map(entry => ({ interfaceName, entry })))
    .filter(({ entry }) => !entry.internal && (entry.family === 'IPv4' || entry.family === 4) && isUsableIpv4(entry.address))
    .map(({ interfaceName, entry }) => ({
      address: entry.address,
      interfaceName,
      interfacePriority: interfacePriority(interfaceName),
      addressPriority: ipv4Priority(entry.address),
    }))
    .sort((left, right) => (
      left.interfacePriority - right.interfacePriority
      || left.addressPriority - right.addressPriority
      || left.interfaceName.localeCompare(right.interfaceName)
      || left.address.localeCompare(right.address)
    ));

  const seenAddresses = new Set<string>();
  return candidates.flatMap(candidate => {
    if (seenAddresses.has(candidate.address)) return [];
    seenAddresses.add(candidate.address);
    return [{
      url: `http://${candidate.address}:${frontendPort}/workspace`,
      source: 'detected' as const,
      address: candidate.address,
      interfaceName: candidate.interfaceName,
    }];
  });
}

export function detectNetworkEntryPoints(options: EntryPointOptions = {}): NetworkEntryPoint[] {
  return buildNetworkEntryPoints(networkInterfaces(), {
    frontendPort: options.frontendPort ?? frontendPortFromEnvironment(),
    publicAppUrl: options.publicAppUrl ?? process.env.PUBLIC_APP_URL,
  });
}
