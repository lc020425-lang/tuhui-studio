import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

export interface ChannelSnapshot {
  provider: string;
  protocol: string;
  model: string;
  baseUrl: string | null;
  capabilities?: Record<string, boolean>;
  apiKey: string;
  proxyUrl: string | null;
}
export interface EncryptedChannelSnapshot {
  revision: string;
  keyId: string;
  ciphertext: string;
}
export interface SnapshotStore {
  insertIfAbsent(snapshot: EncryptedChannelSnapshot): Promise<EncryptedChannelSnapshot>;
  read(revision: string): Promise<(EncryptedChannelSnapshot & { revoked: boolean }) | null>;
}
/** Immutable snapshots are encrypted once, not copied into jobPayload or logs.
 * Keys are dependency-injected from a dedicated keyring; no production env or
 * global config import. Explicit revocation must override an old task's pin. */
export class ChannelSnapshotVault {
  constructor(private readonly keys: ReadonlyMap<string, Buffer>, private readonly activeKeyId: string, private readonly store: SnapshotStore) {
    if (!keys.has(activeKeyId) || [...keys.values()].some(key => key.length !== 32)) throw new Error('Invalid channel snapshot keyring');
  }
  private canonical(value: ChannelSnapshot): string {
    if (!value.provider || !value.protocol || !value.model || !value.apiKey) throw new Error('Incomplete channel snapshot');
    if (value.baseUrl) {
      const url = new URL(value.baseUrl);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid channel endpoint');
    }
    // Internal model endpoints can be legitimate: URL import's public-only
    // policy is intentionally NOT applied to administrator-configured channels.
    return JSON.stringify({ provider: value.provider, protocol: value.protocol, model: value.model,
      baseUrl: value.baseUrl, apiKey: value.apiKey, proxyUrl: value.proxyUrl ?? null,
      ...(value.capabilities ? { capabilities: Object.fromEntries(Object.entries(value.capabilities).sort(([a],[b])=>a.localeCompare(b))) } : {}) });
  }
  private revision(keyId: string, text: string): string {
    return createHmac('sha256', this.keys.get(keyId)!).update('draw-channel-v1\0'+keyId+'\0'+text).digest('hex');
  }
  async capture(value: ChannelSnapshot): Promise<string> {
    const text = this.canonical(value), keyId = this.activeKeyId, revision = this.revision(keyId,text);
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm',this.keys.get(keyId)!,iv,{ authTagLength: 16 });
    cipher.setAAD(Buffer.from(`channel-v1:${keyId}:${revision}`));
    const encrypted = Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);
    const ciphertext = [iv,cipher.getAuthTag(),encrypted].map(x=>x.toString('base64url')).join('.');
    const stored = await this.store.insertIfAbsent({revision,keyId,ciphertext});
    if (stored.revision !== revision || stored.keyId !== keyId) throw new Error('Channel revision identity conflict');
    // Verify the committed winning row, not only our losing random ciphertext.
    this.decode(stored);
    return revision;
  }
  private decode(row: EncryptedChannelSnapshot): ChannelSnapshot {
    const key = this.keys.get(row.keyId);
    if (!key) throw new Error('Pinned channel key is unavailable');
    try {
      const parts=row.ciphertext.split('.'); if(parts.length!==3)throw Error();
      const [iv,tag,data]=parts.map(p=>Buffer.from(p,'base64url'));
      if(iv.length!==12||tag.length!==16)throw Error();
      const decipher=createDecipheriv('aes-256-gcm',key,iv,{ authTagLength: 16 });
      decipher.setAAD(Buffer.from(`channel-v1:${row.keyId}:${row.revision}`));decipher.setAuthTag(tag);
      const text=Buffer.concat([decipher.update(data),decipher.final()]).toString('utf8');
      if(this.revision(row.keyId,text)!==row.revision)throw Error();
      const parsed=JSON.parse(text) as ChannelSnapshot;
      if(this.canonical(parsed)!==text)throw Error();
      return parsed;
    } catch { throw new Error('Pinned channel snapshot failed authentication'); }
  }
  async resolve(revision: string): Promise<ChannelSnapshot> {
    if(!/^[a-f0-9]{64}$/.test(revision))throw new Error('Invalid channel revision');
    const row=await this.store.read(revision);
    if(!row||row.revoked)throw new Error('Pinned channel is missing or revoked; manual review required');
    if(row.revision!==revision)throw new Error('Pinned channel identity mismatch');
    return this.decode(row);
  }
}
