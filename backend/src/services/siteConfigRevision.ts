import { createHash } from 'node:crypto';
export function siteConfigRevision(rows: Array<{key:string;value:string}>, allowed: ReadonlySet<string>): string {
  // Hash stored ciphertext, not plaintext; never return credentials or full values.
  const pairs=rows.filter(r=>allowed.has(r.key)).map(r=>[r.key,r.value]).sort((a,b)=>a[0].localeCompare(b[0]));
  return createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
}
