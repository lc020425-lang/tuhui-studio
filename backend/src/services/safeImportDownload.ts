import http from 'node:http';
import https from 'node:https';
import { promises as dns } from 'node:dns';
import { isIP } from 'node:net';

/** Import URLs are untrusted. Model endpoints have a separate trust policy. */
export function publicImportAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || b === 2))
      || (a === 198 && [18, 19, 51].includes(b)) || (a === 203 && b === 0));
  }
  // Permit global IPv6 unicast only; reject mapped IPv4 and transition/documentation ranges.
  const s = address.toLowerCase();
  return isIP(s) === 6 && /^[23]/.test(s) && !s.startsWith('2001:') && !s.startsWith('2002:') && !s.startsWith('3fff:');
}
export function importUrl(input: string): URL {
  const u = new URL(input);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password
    || (u.port && u.port !== (u.protocol === 'https:' ? '443' : '80'))
    || host.toLowerCase() === 'localhost' || host.toLowerCase().endsWith('.localhost')
    || (isIP(host) && !publicImportAddress(host))) throw new Error('Import URL is not a public HTTP(S) endpoint');
  return u;
}
async function fetchOne(u: URL, maxBytes: number, signal: AbortSignal): Promise<{ text?: string; redirect?: string }> {
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await dns.lookup(host, { all: true });
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(a => !publicImportAddress(a.address))) throw new Error('Import DNS resolved to a non-public address');
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).get(u, {
      signal, agent: false, headers: { Accept: 'application/json', 'Accept-Encoding': 'identity' },
      // Pin the validated resolution; no second DNS lookup at connection time.
      lookup: ((_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
        if (options?.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      }) as http.RequestOptions['lookup'],
    }, res => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        const redirect = res.headers.location; res.destroy();
        if (!redirect) reject(new Error('Import redirect has no target')); else resolve({ redirect });
        return;
      }
      if (status < 200 || status >= 300 || Number(res.headers['content-length']) > maxBytes
        || (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')) {
        res.destroy(); reject(new Error('Import response rejected (status, size or encoding)')); return;
      }
      const chunks: Buffer[] = []; let size = 0;
      res.on('data', (part: Buffer) => {
        size += part.length;
        if (size > maxBytes) { res.destroy(new Error('Import exceeds byte limit')); return; }
        chunks.push(part);
      });
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('Import response interrupted')));
      res.on('end', () => resolve({ text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
  });
}
export async function downloadImportJson(input: string): Promise<string> {
  const signal = AbortSignal.timeout(15000);
  // The deadline also bounds waiting on DNS, not just the socket.
  const work = async () => {
    let u = importUrl(input);
    for (let n = 0; n <= 3; n++) {
      const result = await fetchOne(u, 4_000_000, signal);
      if (result.text !== undefined) return result.text;
      if (n === 3) throw new Error('Too many import redirects');
      u = importUrl(new URL(result.redirect!, u).toString());
    }
    throw new Error('Import failed');
  };
  return Promise.race([work(), new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('Import deadline exceeded')), { once: true }))]);
}
