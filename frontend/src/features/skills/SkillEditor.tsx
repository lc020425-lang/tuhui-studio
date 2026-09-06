import { useId, useRef, useState } from 'react';
import { Button, Dialog, Input, Textarea } from '../../components/studio-ui';
import { createSkill, getSkill, updateSkill } from './api';
import { ActionError, type OverlayCallbacks } from './presentation';
import { useAction } from './requests';
import type { SkillsScope } from './session';
import { DOCUMENT_FIELDS, FIELD_LABELS, type SkillDetail } from './types';
import { contentFromDraft, draftFromContent, LIMITS } from './validation';
import styles from './skills.module.css';

export function SkillEditor({ skill, scope, onClose, onSaved, returnFocusRef }: OverlayCallbacks & {
  skill?: SkillDetail; scope: SkillsScope; onSaved: (skill: SkillDetail) => void;
}) {
  const [base, setBase] = useState(skill);
  const [draft, setDraft] = useState(() => draftFromContent(skill?.currentVersion));
  const action = useAction(scope); const reload = useAction(scope); const formId = useId(); const nameRef = useRef<HTMLInputElement>(null);
  const blocked = action.pending || reload.pending || action.conflict || action.unavailable || reload.unavailable || Boolean(base?.archivedAt);
  const reread = () => {
    if (!base) return;
    void reload.run(request => getSkill(base.id, request.signal), current => {
      setBase(current); setDraft(draftFromContent(current.currentVersion)); action.reset();
    });
  };
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }} title={skill ? '编辑技能' : '新建技能'} size="lg"
    description="仅保存声明式规则，不执行脚本。技能尚未接入创作规划，本页不会把规则应用到创作输入。"
    initialFocusRef={nameRef} returnFocusRef={returnFocusRef}
    footer={<><Button variant="secondary" onClick={onClose}>取消</Button><Button type="submit" form={formId} loading={action.pending} disabled={blocked}>{skill ? '保存为新版本' : '创建技能'}</Button></>}>
    <form id={formId} noValidate className={styles.stack} onSubmit={event => {
      event.preventDefault(); if (blocked) return;
      void action.run(async request => {
        const content = contentFromDraft(draft, base?.currentVersion);
        return base ? updateSkill(base.id, base.revision, content, request.signal) : createSkill(content, request.signal);
      }, onSaved);
    }}>
      <p className={styles.advice}>规则较多，建议在电脑上编辑；手机仍可查看和修改全部字段。</p>
      <p className={styles.hint}>八项均必填，每项 1–16 条，每行一条，每条最多 512 个字符。文档总大小最多 48 KiB，请求体最多 64 KiB；字符按 UTF-16 计数。</p>
      {base && <p className={styles.hint}>基于内容版本 {base.currentVersion.number}，修订号 {base.revision}。保存会新建内容版本，不修改历史版本。所有者（只读）：{base.ownerId}</p>}
      {base?.archivedAt && <p role="alert" className={styles.warning}>技能已归档，请关闭编辑器并恢复技能后再编辑。</p>}
      <ActionError error={action.error} conflict={action.conflict} onReload={reread} />
      <ActionError error={reload.error} />
      {!action.unavailable && !reload.unavailable && <fieldset className={styles.fields} disabled={action.pending || reload.pending}>
        <Input ref={nameRef} label="技能名称" required maxLength={LIMITS.name} value={draft.name} description="最多 120 个字符"
          onChange={event => setDraft(previous => ({ ...previous, name: event.target.value }))} />
        <Textarea label="技能说明" maxLength={LIMITS.description} rows={2} value={draft.description} description="可留空，最多 1000 个字符"
          onChange={event => setDraft(previous => ({ ...previous, description: event.target.value }))} />
        <div className={styles.ruleGrid}>{DOCUMENT_FIELDS.map(key => <Textarea key={key} label={FIELD_LABELS[key]} required rows={4}
          value={draft.document[key]} description="逐行填写规则，空白行不作为有效规则。"
          onChange={event => setDraft(previous => ({ ...previous, document: { ...previous.document, [key]: event.target.value } }))} />)}</div>
      </fieldset>}
      {action.pending && <p role="status">正在保存。关闭窗口不会撤销已到达服务器的操作。</p>}
    </form>
  </Dialog>;
}
