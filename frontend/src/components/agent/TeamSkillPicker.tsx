import { useEffect, useId, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { getAgentSkills, type AgentSkillSummary } from '../../api';

type Props = {
  workspace: 'canvas' | 'video';
  prompt: string;
  onChange: (prompt: string) => void;
  hasReference: boolean;
  disabled?: boolean;
};

/** Inserts the team's compact rules into the editable prompt, including local canvas models. */
export function TeamSkillPicker({ workspace, prompt, onChange, hasReference, disabled = false }: Props) {
  const [skills, setSkills] = useState<AgentSkillSummary[]>([]);
  const [settledKey, setSettledKey] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [notice, setNotice] = useState('');
  const id = useId();
  const requestKey = `${workspace}:${reload}`;
  const loading = settledKey !== requestKey;

  useEffect(() => {
    let cancelled = false;
    getAgentSkills(workspace).then(items => { if (!cancelled) { setSkills(items); setError(''); } })
      .catch(() => { if (!cancelled) setError('团队 Skill 加载失败'); })
      .finally(() => { if (!cancelled) setSettledKey(requestKey); });
    return () => { cancelled = true; };
  }, [workspace, requestKey]);

  const apply = (skillId: string) => {
    const skill = skills.find(item => item.id === skillId);
    if (!skill) return;
    if (skill.requiresReference && !hasReference) { setNotice('请先添加参考图，再应用「' + skill.name + '」。'); return; }
    const suffix = skill.promptSuffix.trim();
    if (!suffix) { setNotice('此 Skill 尚未配置生图约束，请联系管理员。'); return; }
    const current = prompt.trimEnd();
    if (current.endsWith(suffix)) { setNotice('此 Skill 的规则已在提示词中。'); return; }
    const next = [current, suffix].filter(Boolean).join('\n\n');
    if (next.length > 4000) { setNotice('追加规则后超过 4000 字，请先精简提示词。'); return; }
    onChange(next);
    setNotice('已追加「' + skill.name + '」规则，可在提示词中继续修改。');
  };

  return <div className="field" onPointerDown={event => event.stopPropagation()}>
    <label htmlFor={id} className="field-label">团队 Skill</label>
    <span className="select-wrap is-block">
      <select id={id} value="" disabled={disabled || loading || !skills.length} onChange={event => apply(event.target.value)}>
        <option value="">{loading ? '加载中…' : skills.length ? '选择并追加创作规则' : '暂无已启用的 Skill'}</option>
        {skills.map(skill => <option key={skill.id} value={skill.id}>{skill.name}{skill.requiresReference ? '（需参考图）' : ''}</option>)}
      </select>
      <ChevronDown size={14} aria-hidden="true" />
    </span>
    {error && <p role="alert" className="field-error">{error} <button type="button" disabled={disabled} onClick={() => setReload(value => value + 1)} className="text-link text-xs">重试</button></p>}
    {notice && <p role="status" className="field-hint">{notice}</p>}
  </div>;
}
