import {useCreationDialogDirty} from './dirtyRegistry';
import { useRef, useState } from 'react';
import { Button, Dialog, Input, Textarea } from '../../components/studio-ui';
import { createProject, createScheme } from './api';
import { useCreationScope } from './scope';
import type { CommercePlatform, ProductProject, SchemeSummary } from './types';
import { Choice, creationError, Notice, useDiscardGuard } from './ui';
import { responseStatus } from '../assets/validation';
import styles from './creation.module.css';
type Props = { identity: string; platforms: CommercePlatform[]; onClose: () => void } & ({ kind: 'project'; onCreated: (project: ProductProject) => void } | { kind: 'scheme'; projectId: string; onCreated: (scheme: SchemeSummary) => void });
export function NewContextDialog(props: Props) {
  const scope = useCreationScope(props.identity); const guard = useDiscardGuard();
  const [name, setName] = useState(''); const [sku, setSku] = useState(''); const [description, setDescription] = useState(''); const [platformId, setPlatformId] = useState('');
  const [visibility, setVisibility] = useState(props.kind === 'project' ? 'private' : 'inherit');
  const [busy, setBusy] = useState(false); const [uncertain, setUncertain] = useState(false); const [error, setError] = useState(''); const locked = useRef(false); const first = useRef<HTMLInputElement>(null);
  const dirty = !!name || !!sku || !!description || !!platformId || visibility !== (props.kind === 'project' ? 'private' : 'inherit');
  const clearDialogDirty=useCreationDialogDirty(dirty||busy||uncertain,scope);
  const close = () => guard.request(dirty || busy, () => { clearDialogDirty(); scope.invalidate(); props.onClose(); });
  const valid = !!name.trim() && (props.kind === 'project' ? !!sku.trim() : props.platforms.some(p => p.id === platformId));
  const submit = async () => {
    if (!valid || locked.current || uncertain || !scope.isCurrent()) return;
    locked.current = true; setBusy(true); setError(''); const request = scope.begin();
    try {
      if (props.kind === 'project') { const result = await createProject({ sku: sku.trim(), name: name.trim(), description: description.trim(), visibility: visibility as 'private' | 'internal' }, request.signal); if (request.current()) { clearDialogDirty(); props.onCreated(result); } }
      else { const result = await createScheme({ projectId: props.projectId, platformId, name: name.trim(), visibility: visibility as SchemeSummary['visibility'] }, request.signal); if (request.current()) { clearDialogDirty(); props.onCreated(result); } }
    } catch (e) { if (request.current()) { setError(creationError(e, true)); if (!responseStatus(e) || responseStatus(e)! >= 500) setUncertain(true); } }
    finally { request.finish(); if (request.current()) { locked.current = false; setBusy(false); } }
  };
  return <><Dialog open onOpenChange={open => { if (!open) close(); }} title={props.kind === 'project' ? '新建产品项目' : '新建创作方案'} initialFocusRef={first}
    description="创建真实服务端记录；关闭等待不代表已提交操作被撤销。" footer={<><Button variant="secondary" onClick={close}>取消</Button><Button disabled={!valid || uncertain} loading={busy} onClick={() => void submit()}>{props.kind === 'project' ? '创建项目' : '创建方案'}</Button></>}>
    <div className={styles.stack}>{error && <Notice error>{error}{uncertain && <p>请关闭并刷新项目／方案列表核对，再决定是否重新创建。</p>}</Notice>}
      {props.kind === 'project' && <Input label="产品 SKU" ref={first} maxLength={128} value={sku} disabled={busy} onChange={e => setSku(e.target.value)} />}
      <Input label={props.kind === 'project' ? '项目名称' : '方案名称'} ref={props.kind === 'scheme' ? first : undefined} maxLength={200} value={name} disabled={busy} onChange={e => setName(e.target.value)} />
      {props.kind === 'project' ? <Textarea label="项目说明" maxLength={4000} value={description} disabled={busy} onChange={e => setDescription(e.target.value)} />
        : <Choice label="方案平台" value={platformId} disabled={busy} onChange={e => setPlatformId(e.target.value)}><option value="">请选择真实平台</option>{props.platforms.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Choice>}
      <Choice label="可见范围" value={visibility} disabled={busy} onChange={e => setVisibility(e.target.value)}>{props.kind === 'scheme' && <option value="inherit">继承项目</option>}<option value="private">仅自己与管理员</option><option value="internal">团队内部</option></Choice>
      {props.kind === 'scheme' && !props.platforms.length && <Notice>尚无可用平台，请联系管理员配置后刷新列表。不会创建假平台。</Notice>}
    </div>
  </Dialog>{guard.dialog}</>;
}
