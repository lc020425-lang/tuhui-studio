import { useId, useRef, useState } from 'react';
import { Button, Dialog, Textarea } from '../../components/studio-ui';
import { importSkill } from './api';
import { ActionError, type OverlayCallbacks } from './presentation';
import { useAction } from './requests';
import type { SkillsScope } from './session';
import type { SkillDetail } from './types';
import { parseImportJSON } from './validation';
import styles from './skills.module.css';

export function ImportSkillDialog({ scope, onSaved, onClose, returnFocusRef }: OverlayCallbacks & {
  scope: SkillsScope; onSaved: (skill: SkillDetail) => void;
}) {
  const [raw, setRaw] = useState(''); const action = useAction(scope); const formId = useId(); const inputRef = useRef<HTMLTextAreaElement>(null);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }} title="导入独立副本" size="lg" returnFocusRef={returnFocusRef} initialFocusRef={inputRef}
    description="粘贴作者主动导出的完整 JSON 包。服务器会校验声明格式与摘要，通过后创建属于当前账号的独立副本。"
    footer={<><Button variant="secondary" onClick={onClose}>取消</Button><Button type="submit" form={formId} disabled={!raw.trim()} loading={action.pending}>校验并导入副本</Button></>}>
    <form id={formId} className={styles.stack} noValidate onSubmit={event => {
      event.preventDefault(); if (action.pending || !raw.trim()) return;
      void action.run(async request => importSkill(parseImportJSON(raw), request.signal), onSaved);
    }}>
      <p className={styles.hint}>不会读取或修改原技能，也不会同步后续更新。来源仅为包内声明，不代表作者身份已验证。每次导入都创建新副本，不合并覆盖。</p>
      <Textarea ref={inputRef} label="技能包 JSON" required rows={15} className={styles.jsonInput} value={raw} maxLength={65536} disabled={action.pending}
        description="最多 64 KiB。只接受首版个人技能包；保留原始内容、来源与摘要，不上传或执行脚本。"
        onChange={event => setRaw(event.target.value)} />
      <ActionError error={action.error} />
      {action.pending && <p role="status">正在校验并导入。关闭窗口不会撤销已到达服务器的操作。</p>}
    </form>
  </Dialog>;
}
