import { useRef, useState, type FormEvent, type RefObject } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { CommercePlatform } from '../../api';
import { Button, Dialog, ErrorState, Input, LoadingState, Textarea } from '../../components/studio-ui';
import { inspectRules, validVersion, validateWrite, type PlatformWrite } from './rules';
import styles from './platforms.module.css';

interface Props {
  item: CommercePlatform | null; pending: boolean; reloading: boolean; failure: string | null;
  returnFocusRef: RefObject<HTMLElement>; onClose: () => void; onReload: () => void; onSave: (value: PlatformWrite) => void;
}
function RuleList({ title, values, disabled, onChange }: {
  title: string; values: string[]; disabled: boolean; onChange: (values: string[]) => void;
}) {
  return <fieldset className={styles.ruleGroup} disabled={disabled}>
    <legend>{title}</legend>
    {values.length === 0 && <p className={styles.hint}>尚未设置；没有规则时可保持为空。</p>}
    {values.map((value, index) => <div className={styles.ruleRow} key={index}>
      <Textarea label={`${title} ${index + 1}`} value={value} rows={2} disabled={disabled}
        onChange={event => onChange(values.map((previous, position) => position === index ? event.target.value : previous))} />
      <Button variant="ghost" size="icon" disabled={disabled} aria-label={`移除${title} ${index + 1}`}
        onClick={() => onChange(values.filter((_previous, position) => position !== index))}><Trash2 size={16} aria-hidden="true" /></Button>
    </div>)}
    <Button variant="secondary" size="sm" disabled={disabled} onClick={() => onChange([...values, ''])}>
      <Plus size={15} aria-hidden="true" />添加{title}
    </Button>
  </fieldset>;
}

export function PlatformEditor({ item, pending, reloading, failure, returnFocusRef, onClose, onReload, onSave }: Props) {
  const [original] = useState(() => inspectRules(item ? item.rules : {}));
  const [name, setName] = useState(item?.name ?? ''), [description, setDescription] = useState(item?.description ?? '');
  const [sortOrder, setSortOrder] = useState(String(item?.sortOrder ?? 0)), [isActive, setActive] = useState(item?.isActive ?? true);
  const [mandatory, setMandatory] = useState(original.mandatory), [defaults, setDefaults] = useState(original.defaults);
  const [validation, setValidation] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const locked = pending || reloading;
  const submit = (event: FormEvent) => {
    event.preventDefault(); if (locked || failure) return;
    try {
      if (item && !validVersion(item.rulesVersion)) throw new Error('平台版本信息无效，请重新加载最新版本。');
      if (!/^\d+$/.test(sortOrder)) throw new Error('显示排序须为 0–10000 的整数。');
      if (!original.record) throw new Error('既有规则不是 JSON 对象，无法安全保存，请重新加载。');
      const rules = original.editable ? { ...original.record, mandatory, defaults } : original.record;
      const value = validateWrite({ name, description, sortOrder: Number(sortOrder), isActive, rules });
      setValidation(null); onSave(value);
    } catch (error) { setValidation(error instanceof Error ? error.message : '请检查输入。'); }
  };
  return <Dialog open title={item ? '编辑平台' : '新增平台'} size="lg" closeLabel="关闭平台编辑器"
    description="必须要求与推荐默认值分别保存。历史方案保留当时的规范快照。"
    initialFocusRef={nameRef} returnFocusRef={returnFocusRef} onOpenChange={open => { if (!open && !locked) onClose(); }}>
    <form className={styles.editor} onSubmit={submit} noValidate aria-busy={locked}>
      <Input label="平台名称" ref={nameRef} required maxLength={80} value={name} disabled={locked} onChange={event => setName(event.target.value)} />
      <Textarea label="平台说明" maxLength={2000} value={description} disabled={locked} onChange={event => setDescription(event.target.value)} />
      <div className={styles.basics}>
        <Input label="显示排序" type="number" min={0} max={10000} step={1} value={sortOrder} disabled={locked} onChange={event => setSortOrder(event.target.value)} />
        <Input label="启用平台" type="checkbox" className={styles.checkbox} checked={isActive} disabled={locked} onChange={event => setActive(event.target.checked)} />
      </div>
      {original.editable ? <>
        <p className={styles.hint}>必须要求是不可违背的约束；推荐默认值是可以调整的建议。每个条目独立保存，可包含多行文字。</p>
        <RuleList title="必须要求" values={mandatory} disabled={locked} onChange={setMandatory} />
        <RuleList title="推荐默认值" values={defaults} disabled={locked} onChange={setDefaults} />
        <p className={styles.hint}>未在此编辑器中展示的旧规则字段将原样保留。完整 JSON 上限为 20000 个字符。</p>
      </> : <section className={styles.legacy}>
        <h3>旧规则格式只读</h3>
        <p>必须要求或推荐默认值不是字符串数组，暂不支持在此编辑。修改基本信息或启停时，现有规则将原样保留，不转换或清空。</p>
        <Textarea label="现有平台规则 JSON（只读）" value={original.json} readOnly rows={8} className={styles.json} />
      </section>}
      {validation && <p role="alert" className={styles.validation}>{validation}</p>}
      {failure && <ErrorState title="尚未确认保存" description={failure} retryLabel="重新加载最新版本" onRetry={onReload} retrying={reloading} />}
      {(failure || (item && !validVersion(item.rulesVersion))) && <p className={styles.hint}>重新加载会放弃当前未保存的修改，并读取服务器的完整规则与新版本；不会自动再次提交。</p>}
      {item && !validVersion(item.rulesVersion) && !failure && <ErrorState description="平台版本信息无效。" retryLabel="重新加载最新版本" onRetry={onReload} />}
      {reloading && <LoadingState label="正在重新加载平台…" />}
      <footer className={styles.editorActions}>
        <Button variant="secondary" disabled={locked} onClick={onClose}>取消编辑</Button>
        <Button type="submit" loading={pending} disabled={locked || Boolean(failure) || !name.trim() || !original.record || Boolean(item && !validVersion(item.rulesVersion))}>保存平台</Button>
      </footer>
    </form>
  </Dialog>;
}
