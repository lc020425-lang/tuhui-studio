import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, Dialog, ErrorState, Input, LoadingState, Textarea } from '../../components/studio-ui';
import { createPreference, deletePreference, getPreference, updatePreference } from './api';
import { ActionError, type OverlayCallbacks } from './presentation';
import { useAction, useResource } from './requests';
import type { SkillsScope } from './session';
import { LIMITS } from './validation';
import styles from './skills.module.css';

export function PreferenceDialog({ id, mode, scope, onClose, onSaved, returnFocusRef }: OverlayCallbacks & {
  id?: string; mode: 'create' | 'edit' | 'delete'; scope: SkillsScope; onSaved: () => void;
}) {
  const load = useCallback((signal: AbortSignal) => getPreference(id!, signal), [id]);
  const resource = useResource(scope, id ?? null, load); const action = useAction(scope);
  const [name, setName] = useState(''); const [rule, setRule] = useState(''); const [confirmed, setConfirmed] = useState(false);
  const formId = useId(); const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!resource.data || resource.loading || resource.error) return;
    setName(resource.data.name); setRule(resource.data.rule); setConfirmed(false); action.reset();
  }, [resource.data, resource.generation, resource.loading, resource.error]);
  const reread = () => { setConfirmed(false); resource.reload(); };
  const visible = !action.unavailable && (mode === 'create' || Boolean(resource.data));
  const blocked = action.pending || action.conflict || action.unavailable || resource.loading || Boolean(resource.error) || !visible;
  const title = mode === 'delete' ? '删除长期偏好' : mode === 'edit' ? '编辑长期偏好' : '新增长期偏好';
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }} title={title} size="md" returnFocusRef={returnFocusRef}
    {...(mode === 'create' ? { initialFocusRef: nameRef } : {})}
    description={mode === 'delete' ? '删除后不再保留这条长期偏好。此操作不会修改技能或创作记录。' : '仅由你手工填写并明确确认后保存；不会从行为或临时要求自动推断偏好。'}
    footer={<><Button variant="secondary" onClick={onClose}>取消</Button>
      <Button type="submit" form={formId} variant={mode === 'delete' ? 'danger' : 'primary'} loading={action.pending}
        disabled={blocked || (mode !== 'delete' && !confirmed)}>{mode === 'delete' ? '确认删除偏好' : '确认保存偏好'}</Button></>}>
    <form id={formId} noValidate className={styles.stack} onSubmit={event => {
      event.preventDefault(); if (blocked || (mode !== 'delete' && !confirmed)) return;
      void action.run(async request => {
        if (mode === 'delete' && resource.data) return deletePreference(resource.data.id, resource.data.revision, request.signal);
        const input = { name, rule, confirmed };
        return resource.data ? updatePreference(resource.data.id, resource.data.revision, input, request.signal) : createPreference(input, request.signal);
      }, onSaved);
    }}>
      {resource.loading && <LoadingState label="正在读取长期偏好" />}
      {resource.error && <ErrorState title="无法读取偏好" description={resource.error} onRetry={reread} />}
      <ActionError error={action.error} conflict={action.conflict} onReload={reread} />
      {visible && <>
        {resource.data && <p className={styles.hint}>所有者（只读）：{resource.data.ownerId} · 修订号 {resource.data.revision}</p>}
        {mode === 'delete' ? <section className={styles.confirmation}><h3>{resource.data?.name}</h3><p className={styles.prose}>{resource.data?.rule}</p><p>请核对内容，再确认删除。</p></section> : <fieldset className={styles.fields} disabled={action.pending || resource.loading || Boolean(resource.error)}>
          <Input ref={nameRef} label="偏好名称" required maxLength={LIMITS.name} value={name} description="最多 120 个字符"
            onChange={event => { setName(event.target.value); setConfirmed(false); }} />
          <Textarea label="偏好规则" required maxLength={LIMITS.preferenceRule} rows={7} value={rule} description="最多 2000 个字符；仅声明式文本。不要把本次临时要求保存为长期偏好。"
            onChange={event => { setRule(event.target.value); setConfirmed(false); }} />
          <label className={styles.checkbox}><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
            <span>我确认将以上规则保存为长期偏好</span></label>
          <p className={styles.hint}>修改文本后需重新勾选确认。保存不会自动修改个人技能。</p>
        </fieldset>}
      </>}
      {action.pending && <p role="status">正在提交。关闭窗口不会撤销已到达服务器的操作。</p>}
    </form>
  </Dialog>;
}
