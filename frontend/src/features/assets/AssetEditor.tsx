import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Button, Dialog, ErrorState, Input, Select, Textarea } from '../../components/studio-ui';
import * as api from './api';
import type { AssetRequest, AssetRequestScope } from './session';
import type { AssetDTO, AssetProject, AssetVisibility } from './types';
import { assetError, bytesLabel, fileError, textError } from './validation';
import styles from './assets.module.css';

const visibilityOptions = [{ value: 'private', label: '私有' }, { value: 'internal', label: '内部共享' }];
type EditorProps = {
  scope: AssetRequestScope; onClose: () => void; onSaved: (asset: AssetDTO) => void; returnFocusRef: RefObject<HTMLElement>;
} & ({ mode: 'create' } | { mode: 'edit' | 'version'; asset: AssetDTO });

export function AssetEditor(props: EditorProps) {
  const initial = props.mode === 'create' ? undefined : props.asset;
  const [name, setName] = useState(initial?.name || '');
  const [description, setDescription] = useState(initial?.description || '');
  const [visibility, setVisibility] = useState<AssetVisibility>(initial?.visibility || 'private');
  const [projectId, setProjectId] = useState('none');
  const [file, setFile] = useState<File | null>(null);
  const [imageError, setImageError] = useState<string>();
  const [validation, setValidation] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<AssetRequest | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const formId = `asset-${props.mode}-form`;
  const [projects, setProjects] = useState<AssetProject[]>([]);
  const [projectPage, setProjectPage] = useState(1);
  const [projectsMore, setProjectsMore] = useState(false);
  const [projectsBusy, setProjectsBusy] = useState(false);
  const [projectError, setProjectError] = useState<string>();
  const [projectRetry, setProjectRetry] = useState(0);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (props.mode !== 'create') return;
    const request = props.scope.begin();
    setProjectsBusy(true); setProjectError(undefined);
    if (request.current()) void api.listAssetProjects(projectPage, request.signal).then(result => {
      if (!request.current()) return;
      setProjects(current => projectPage === 1 ? result.items : [...current, ...result.items.filter(item => !current.some(old => old.id === item.id))]);
      setProjectsMore(result.hasMore);
    }).catch(reason => { if (request.current()) setProjectError(assetError(reason)); }).finally(() => { if (request.current()) setProjectsBusy(false); request.finish(); });
    return request.abort;
  }, [props.mode, props.scope, projectPage, projectRetry]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending.current || !props.scope.isCurrent()) return;
    const invalidText = props.mode === 'version' ? undefined : textError(name, description, props.mode === 'create');
    const invalidImage = props.mode === 'edit' ? undefined : fileError(file);
    setValidation(invalidText); setImageError(invalidImage); setError(undefined);
    if (invalidText || invalidImage) return;
    const request = props.scope.begin(); pending.current = request; setBusy(true);
    try {
      const metadata = { name: name.trim(), description: description.trim(), visibility };
      const saved = props.mode === 'create'
        ? await api.uploadAsset({ ...metadata, ...(projectId !== 'none' ? { projectId } : {}) }, file!, request.signal)
        : props.mode === 'version' ? await api.appendAssetVersion(props.asset.id, file!, request.signal)
          : await api.updateAsset(props.asset.id, metadata, request.signal);
      if (request.current()) props.onSaved(saved);
    } catch (reason) { if (request.current()) setError(assetError(reason, true)); }
    finally { if (request.current()) setBusy(false); request.finish(); if (pending.current === request) pending.current = null; }
  };
  const title = props.mode === 'create' ? '上传素材' : props.mode === 'edit' ? '编辑素材信息' : '添加文件版本';
  const submitLabel = props.mode === 'create' ? '保存素材' : props.mode === 'edit' ? '保存信息' : '保存新版本';
  return <Dialog open onOpenChange={open => { if (!open) props.onClose(); }} title={title}
    description={props.mode === 'version' ? '新增文件建立独立版本，不覆盖已有文件与引用。' : '元数据由服务端保存；修改不会重写旧文件版本的名称与说明快照。'}
    returnFocusRef={props.returnFocusRef} initialFocusRef={props.mode === 'version' ? fileRef : nameRef}
    footer={<><Button variant="ghost" onClick={props.onClose}>关闭</Button><Button type="submit" form={formId} loading={busy}>{submitLabel}</Button></>}>
    <form id={formId} onSubmit={event => void submit(event)} className={styles.form} noValidate>
      {props.mode !== 'edit' && <Input ref={fileRef} label="图片文件" type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
        description={file ? `${file.name} · ${bytesLabel(file.size)}` : '一次上传一张 PNG / JPEG / WebP，最大 5 MiB。'} error={imageError}
        onChange={event => {
          const files = event.currentTarget.files;
          const next = files?.length === 1 ? files[0] : null;
          const invalid = files && files.length > 1 ? '一次只能上传一张图片。' : fileError(next);
          setImageError(invalid); setFile(invalid ? null : next);
          if (invalid) event.currentTarget.value = '';
        }} />}
      {props.mode !== 'version' && <>
        <Input ref={nameRef} label="素材名称" value={name} onChange={event => setName(event.target.value)} maxLength={200} error={validation} disabled={busy} />
        <Textarea label="素材说明" value={description} onChange={event => setDescription(event.target.value)} maxLength={4000} disabled={busy}
          description={props.mode === 'create' ? '上传说明最多 4000 字节；请简要描述素材事实。' : '最多 4000 个字符。'} />
        <Select label="可见范围" value={visibility} onValueChange={value => { if (value === 'private' || value === 'internal') setVisibility(value); }} options={visibilityOptions} disabled={busy}
          description="默认私有；内部共享仍受所属项目和方案的权限约束，不会扩大项目范围。" />
      </>}
      {props.mode === 'create' && <div className={styles.stack}>
        <Select label="所属项目（可选）" value={projectId} onValueChange={setProjectId} disabled={busy}
          options={[{ value: 'none', label: '不关联项目' }, ...projects.map(project => ({ value: project.id, label: `${project.sku} · ${project.name}` }))]} />
        {projectsBusy && <p role="status">正在读取项目…</p>}
        {projectError && <ErrorState title="项目列表暂不可用" description={`${projectError} 仍可选择不关联项目。`} onRetry={() => setProjectRetry(value => value + 1)} />}
        {projectsMore && !projectError && <Button variant="ghost" loading={projectsBusy} onClick={() => setProjectPage(value => value + 1)}>加载更多项目</Button>}
      </div>}
      {error && <ErrorState title="操作未完成" description={error} />}
      {busy && <p className={styles.hint}>关闭仅停止本页等待，不会撤回已经提交到服务端的操作；重新提交前请刷新核对。</p>}
    </form>
  </Dialog>;
}
