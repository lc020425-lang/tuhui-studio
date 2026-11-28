import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowDown, ArrowUp, Download, FileUp, Github, Link2, Pencil, Plus, RotateCcw, Save, Search, Sparkles, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  createAdminSkill, deleteAdminSkill, downloadAdminSkills, getAdminSkills, importAdminSkillFromUrl,
  importAdminSkillsFile, IMAGE_ASPECT_RATIOS, previewGitHubSkill, reorderAdminSkills, resetAdminSkill, setAdminSkillEnabled,
  SKILL_WORKSPACE_LABELS, updateAdminSkill,
  type AdminSkillsView, type AgentSkill, type SkillImportPreview, type SkillWorkspace,
} from '../../api';
import { Dialog } from '../common/Dialog';
import { RequestFeedback, useAdminRequest } from './adminRequests';
import { useApplicationProfile } from '../../contexts/ApplicationProfile';

const WORKSPACES: SkillWorkspace[] = ['workspace', 'video', 'suite'];
const SOURCE_LABELS: Record<AgentSkill['source'], string> = { builtin: '内置', custom: '自定义', json: 'JSON 导入', github: 'GitHub' };
const QUALITIES = ['low', 'medium', 'high', 'standard', 'hd'] as const;

const emptySkill = (): AgentSkill => ({
  id: '', name: '', description: '', plannerSummary: '', instructions: '', promptSuffix: '', enabled: true,
  keywords: [], workspaces: ['workspace'], action: 'generate', requiresReference: false, defaultConfig: {},
  analysisFocus: [], taskPlan: [], qualityRules: [], source: 'custom', sourceUrl: '', sourceRepository: '', sourcePath: '',
  sourceCommit: '', sourceContentHash: '', license: '', sortOrder: 0,
});

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 后台「团队 Skill」：参考 VOZEB 的 Agent Skills（分类、触发词、能力约束、来源和启停）。 */
export function TeamSkillsTab() {
  const personal = useApplicationProfile()?.edition === 'personal';
  const [view, setView] = useState<AdminSkillsView>({ skills: [], builtinIds: [], workspaces: WORKSPACES });
  const [query, setQuery] = useState('');
  const [workspace, setWorkspace] = useState<SkillWorkspace | 'all'>('all');
  const [editing, setEditing] = useState<{ skill: AgentSkill; isNew: boolean } | null>(null);
  const [githubOpen, setGithubOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const load = useAdminRequest('Skill 列表加载失败');
  const action = useAdminRequest('Skill 操作失败');

  const { run: runLoad } = load;
  const reload = useCallback(() => runLoad(getAdminSkills, setView), [runLoad]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return view.skills.filter(skill => (workspace === 'all' || skill.workspaces.includes(workspace))
      && (!keyword || `${skill.name} ${skill.id} ${skill.description} ${skill.keywords.join(' ')}`.toLowerCase().includes(keyword)));
  }, [query, view.skills, workspace]);

  const run = (work: () => Promise<AdminSkillsView>, message?: string) => action.run(work, next => {
    setView(next);
    if (message) toast.success(message);
  });

  const move = (skill: AgentSkill, direction: -1 | 1) => {
    const ids = view.skills.map(item => item.id);
    const index = ids.indexOf(skill.id);
    const target = index + direction;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    void run(() => reorderAdminSkills(ids));
  };

  const importFile = async (file: File) => {
    let content: unknown;
    try {
      content = JSON.parse(await file.text());
    } catch {
      toast.error('文件不是有效的 JSON');
      return;
    }
    void run(() => importAdminSkillsFile(content), '导入完成，同 ID 的 Skill 已覆盖');
  };

  const importUrl = () => {
    const url = window.prompt('输入 Skill JSON 文件地址（数组或 { "skills": [...] }）');
    if (url?.trim()) void run(() => importAdminSkillFromUrl(url.trim()), '已从地址导入 Skill');
  };

  const exportAll = () => action.run(() => downloadAdminSkills(), blob => saveBlob(blob, 'creative-skills.json'));

  const busy = load.loading || action.loading;

  return <motion.div initial={false} className="space-y-5">
    <div className="admin-page-heading">
      <div><h2>{personal ? '创作 Skill' : '团队 Skill'}</h2>
      <p className="mt-1 text-xs">Skill 是{personal ? '你积累' : '团队沉淀'}的创作规则：工作台直接生图时追加精简约束，电商套图使用结构化字段。通用助手的规则在 Open WebUI 中管理。内置 Skill 可修改或停用，随时可以恢复默认。</p></div>
    </div>



    <section className="card space-y-4 rounded-2xl p-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-base font-semibold"><Sparkles size={17} />Skill 库（{view.skills.length}）</h3>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => setEditing({ skill: emptySkill(), isNew: true })} className="btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs"><Plus size={13} />新建 Skill</button>
          <button type="button" disabled={busy} onClick={() => setGithubOpen(true)} className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs"><Github size={13} />从 GitHub 导入</button>
          <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importFile(file); }} />
          <button type="button" disabled={busy} onClick={() => fileInput.current?.click()} className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs"><FileUp size={13} />导入 JSON</button>
          <button type="button" disabled={busy} onClick={importUrl} className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs"><Link2 size={13} />从地址导入</button>
          <button type="button" disabled={busy || !view.skills.length} onClick={() => void exportAll()} className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs"><Download size={13} />导出全部</button>
        </div>
      </header>
      <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1fr)_188px]">
        <label className="relative block">
          <Search size={14} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 opacity-60" />
          <input className="input-field settings-pill-input pl-9 text-sm" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索名称、ID、说明或触发词" aria-label="搜索 Skill" />
        </label>
        <select className="input-field settings-pill-input text-sm" value={workspace} onChange={event => setWorkspace(event.target.value as SkillWorkspace | 'all')} aria-label="按使用位置筛选">
          <option value="all">全部使用位置</option>
          {WORKSPACES.map(item => <option key={item} value={item}>{SKILL_WORKSPACE_LABELS[item]}</option>)}
        </select>
      </div>
      <RequestFeedback request={load} label="Skill 列表" onRetry={() => void reload()} />
      <RequestFeedback request={action} label="Skill 操作" />
      <div className="space-y-2.5">
        {visible.map(skill => {
          const builtin = view.builtinIds.includes(skill.id);
          const index = view.skills.findIndex(item => item.id === skill.id);
          return <div key={skill.id} className="flex flex-col gap-3 rounded-2xl border border-[var(--line)] bg-[var(--bg-panel)] p-3.5 transition-colors hover:border-[var(--line-strong)] lg:flex-row lg:items-center lg:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-semibold">{skill.name}</span>
                <span className="rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] text-[var(--fg-muted)]">{SOURCE_LABELS[skill.source]}</span>
                {skill.action === 'edit' && <span className="rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] text-[var(--fg-muted)]">编辑类</span>}
                {skill.requiresReference && <span className="rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-600 dark:text-amber-400">需参考图</span>}
                {skill.workspaces.map(item => <span key={item} className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-600 dark:text-sky-400">{SKILL_WORKSPACE_LABELS[item]}</span>)}
              </div>
              <p className="mt-1 line-clamp-2 text-xs text-[var(--fg-muted)]">{skill.description || skill.plannerSummary}</p>
              <p className="mt-1 font-mono text-[10.5px] text-[var(--fg-subtle)]">{skill.id}{skill.sourceRepository ? ` · ${skill.sourceRepository}@${skill.sourceCommit.slice(0, 7)}` : ''}{skill.license ? ` · ${skill.license}` : ''}</p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <button type="button" disabled={busy || index <= 0} onClick={() => move(skill, -1)} className="btn-ghost h-8 w-8 rounded-full p-0" aria-label={`上移 ${skill.name}`}><ArrowUp size={13} /></button>
              <button type="button" disabled={busy || index >= view.skills.length - 1} onClick={() => move(skill, 1)} className="btn-ghost h-8 w-8 rounded-full p-0" aria-label={`下移 ${skill.name}`}><ArrowDown size={13} /></button>
              <button type="button" disabled={busy} onClick={() => void run(() => setAdminSkillEnabled(skill.id, !skill.enabled), skill.enabled ? `已停用 ${skill.name}` : `已启用 ${skill.name}`)}
                className={`rounded-full border px-3 py-1 text-xs font-medium ${skill.enabled ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400'}`}>{skill.enabled ? '已启用' : '已停用'}</button>
              <button type="button" disabled={busy} onClick={() => setEditing({ skill: { ...skill }, isNew: false })} className="btn-ghost inline-flex h-8 items-center gap-1 rounded-full px-3 text-xs"><Pencil size={12} />编辑</button>
              <button type="button" disabled={busy} onClick={() => void action.run(() => downloadAdminSkills(skill.id), blob => saveBlob(blob, `${skill.id}.json`))} className="btn-ghost h-8 w-8 rounded-full p-0" aria-label={`下载 ${skill.name}`}><Download size={13} /></button>
              {builtin
                ? <button type="button" disabled={busy} onClick={() => { if (window.confirm(`把「${skill.name}」恢复为内置版本？你的修改会被覆盖。`)) void run(() => resetAdminSkill(skill.id), '已恢复默认'); }} className="btn-ghost h-8 w-8 rounded-full p-0" aria-label={`恢复默认 ${skill.name}`} title="恢复默认"><RotateCcw size={13} /></button>
                : <button type="button" disabled={busy} onClick={() => { if (window.confirm(`删除 Skill「${skill.name}」？`)) void run(() => deleteAdminSkill(skill.id), '已删除'); }} className="inline-flex h-8 w-8 items-center justify-center rounded-full text-rose-500 hover:bg-rose-500/10" aria-label={`删除 ${skill.name}`}><Trash2 size={13} /></button>}
            </div>
          </div>;
        })}
        {!visible.length && !load.loading && <div className="rounded-2xl border border-dashed border-[var(--line)] p-8 text-center text-sm text-[var(--fg-subtle)]">没有匹配的 Skill</div>}
      </div>
    </section>

    {editing && <SkillEditor
      initial={editing.skill}
      isNew={editing.isNew}
      onClose={() => setEditing(null)}
      onSaved={next => { setView(next); setEditing(null); toast.success(editing.isNew ? 'Skill 已创建' : 'Skill 已保存'); }}
    />}
    {githubOpen && <GitHubImportDialog
      onClose={() => setGithubOpen(false)}
      onDraft={draft => { setGithubOpen(false); setEditing({ skill: draft, isNew: true }); }}
    />}
  </motion.div>;
}

function lines(value: string): string[] {
  return value.split('\n').map(item => item.trim()).filter(Boolean);
}

function SkillEditor({ initial, isNew, onClose, onSaved }: {
  initial: AgentSkill;
  isNew: boolean;
  onClose: () => void;
  onSaved: (view: AdminSkillsView) => void;
}) {
  const [skill, setSkill] = useState<AgentSkill>(initial);
  const [keywords, setKeywords] = useState(initial.keywords.join('，'));
  const [structured, setStructured] = useState({
    analysisFocus: initial.analysisFocus.join('\n'),
    taskPlan: initial.taskPlan.join('\n'),
    qualityRules: initial.qualityRules.join('\n'),
  });
  const saving = useAdminRequest('Skill 保存失败');
  const patch = (value: Partial<AgentSkill>) => setSkill(current => ({ ...current, ...value }));
  const toggleWorkspace = (workspace: SkillWorkspace) => patch({
    workspaces: skill.workspaces.includes(workspace) ? skill.workspaces.filter(item => item !== workspace) : [...skill.workspaces, workspace],
  });

  const save = () => saving.run(async () => {
    if (!/^[a-z0-9][a-z0-9_-]{2,63}$/.test(skill.id.trim())) throw new Error('Skill ID 需为 3-64 位小写字母、数字、- 或 _');
    if (!skill.name.trim()) throw new Error('请填写名称');
    if (skill.instructions.trim().length < 10) throw new Error('执行规则至少 10 个字符');
    if (!skill.workspaces.length) throw new Error('至少选择一个使用位置');
    const payload: AgentSkill = {
      ...skill,
      id: skill.id.trim(),
      keywords: keywords.split(/[,，、\n]/).map(item => item.trim()).filter(Boolean),
      analysisFocus: lines(structured.analysisFocus),
      taskPlan: lines(structured.taskPlan),
      qualityRules: lines(structured.qualityRules),
    };
    return isNew ? createAdminSkill(payload) : updateAdminSkill(skill.id, payload);
  }, onSaved);

  return <Dialog open onClose={onClose} title={isNew ? '新建 Skill' : `编辑 Skill · ${initial.name}`} size="lg" footer={
    <div className="flex justify-end gap-2">
      <button type="button" onClick={onClose} className="btn-ghost px-4 py-2 text-sm">取消</button>
      <button type="button" disabled={saving.loading} onClick={() => void save()} className="btn-primary flex items-center gap-1.5 px-4 py-2 text-sm"><Save size={14} />保存</button>
    </div>
  }>
    <div className="max-h-[72vh] space-y-4 overflow-y-auto p-5 text-sm">
      {skill.source === 'github' && <p className="rounded-lg border border-sky-500/30 bg-sky-500/5 px-3 py-2 text-xs">来源：{skill.sourceRepository} · {skill.sourcePath} @ {skill.sourceCommit.slice(0, 7)}{skill.license ? ` · 许可 ${skill.license}` : ''}。第三方内容请确认后再启用。</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block"><span className="mb-1 block text-xs">Skill ID{isNew ? '' : '（不可修改）'}</span>
          <input className="input-field font-mono text-sm" value={skill.id} disabled={!isNew} maxLength={64} onChange={event => patch({ id: event.target.value.toLowerCase() })} placeholder="例如 white-background-hero" />
        </label>
        <label className="block"><span className="mb-1 block text-xs">名称</span>
          <input className="input-field text-sm" value={skill.name} maxLength={60} onChange={event => patch({ name: event.target.value })} placeholder="例如 白底主图" />
        </label>
        <label className="block sm:col-span-2"><span className="mb-1 block text-xs">用途说明（用户在选择时看到）</span>
          <input className="input-field text-sm" value={skill.description} maxLength={240} onChange={event => patch({ description: event.target.value })} />
        </label>
        <label className="block sm:col-span-2"><span className="mb-1 block text-xs">何时使用（给规划模型的判断依据）</span>
          <input className="input-field text-sm" value={skill.plannerSummary} maxLength={240} onChange={event => patch({ plannerSummary: event.target.value })} />
        </label>
      </div>
      <label className="block"><span className="mb-1 block text-xs">执行规则（每个创作任务都会遵守，建议 4-12 行）</span>
        <textarea className="input-field min-h-[180px] font-mono text-xs leading-5" value={skill.instructions} maxLength={6000} onChange={event => patch({ instructions: event.target.value })} />
        <span className="mt-1 block text-right text-[10px]">{skill.instructions.length}/6000</span>
      </label>
      <label className="block"><span className="mb-1 block text-xs">生图约束（对话生图直接追加到提示词，留空则取规则前几行）</span>
        <textarea className="input-field min-h-[70px] text-xs leading-5" value={skill.promptSuffix} maxLength={800} onChange={event => patch({ promptSuffix: event.target.value })} />
      </label>
      <label className="block"><span className="mb-1 block text-xs">触发词（逗号分隔）</span>
        <input className="input-field text-sm" value={keywords} onChange={event => setKeywords(event.target.value)} placeholder="主图，白底图，淘宝" />
      </label>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-xs">使用位置</legend>
        <div className="flex flex-wrap gap-3">{WORKSPACES.map(item => <label key={item} className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={skill.workspaces.includes(item)} onChange={() => toggleWorkspace(item)} />{SKILL_WORKSPACE_LABELS[item]}</label>)}</div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-4">
        <label className="block"><span className="mb-1 block text-xs">类型</span>
          <select className="input-field w-full text-sm" value={skill.action} onChange={event => patch({ action: event.target.value as AgentSkill['action'] })}>
            <option value="generate">生成</option><option value="edit">基于参考图编辑</option>
          </select>
        </label>
        <label className="block"><span className="mb-1 block text-xs">默认比例</span>
          <select className="input-field w-full text-sm" value={skill.defaultConfig.ratio || ''} onChange={event => patch({ defaultConfig: { ...skill.defaultConfig, ratio: (event.target.value || undefined) as AgentSkill['defaultConfig']['ratio'] } })}>
            <option value="">不指定</option>{IMAGE_ASPECT_RATIOS.map(ratio => <option key={ratio} value={ratio}>{ratio}</option>)}
          </select>
        </label>
        <label className="block"><span className="mb-1 block text-xs">默认画质</span>
          <select className="input-field w-full text-sm" value={skill.defaultConfig.quality || ''} onChange={event => patch({ defaultConfig: { ...skill.defaultConfig, quality: (event.target.value || undefined) as AgentSkill['defaultConfig']['quality'] } })}>
            <option value="">不指定</option>{QUALITIES.map(quality => <option key={quality} value={quality}>{quality}</option>)}
          </select>
        </label>
        <label className="block"><span className="mb-1 block text-xs">默认张数</span>
          <select className="input-field w-full text-sm" value={skill.defaultConfig.count ? String(skill.defaultConfig.count) : ''} onChange={event => patch({ defaultConfig: { ...skill.defaultConfig, count: event.target.value ? Number(event.target.value) : undefined } })}>
            <option value="">不指定</option>{[1, 2, 3, 4].map(count => <option key={count} value={count}>{count}</option>)}
          </select>
        </label>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={skill.requiresReference} onChange={event => patch({ requiresReference: event.target.checked })} />必须上传参考图才能使用</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={skill.enabled} onChange={event => patch({ enabled: event.target.checked })} />启用</label>
      {skill.workspaces.includes('suite') && <fieldset className="space-y-3 rounded-lg border border-surface-border/60 p-3">
        <legend className="px-1 text-xs">电商套图结构化字段（每行一条）</legend>
        {(['analysisFocus', 'taskPlan', 'qualityRules'] as const).map(field => <label key={field} className="block">
          <span className="mb-1 block text-xs">{field === 'analysisFocus' ? '分析重点' : field === 'taskPlan' ? '任务步骤' : '质量规则'}</span>
          <textarea className="input-field min-h-[70px] text-xs leading-5" value={structured[field]} onChange={event => setStructured(current => ({ ...current, [field]: event.target.value }))} />
        </label>)}
      </fieldset>}
      <RequestFeedback request={saving} label="Skill 保存" />
    </div>
  </Dialog>;
}

function GitHubImportDialog({ onClose, onDraft }: { onClose: () => void; onDraft: (draft: AgentSkill) => void }) {
  const [url, setUrl] = useState('');
  const [refine, setRefine] = useState(true);
  const [preview, setPreview] = useState<SkillImportPreview | null>(null);
  const request = useAdminRequest('GitHub 导入失败');
  const fetchPreview = (path?: string) => request.run(() => previewGitHubSkill({ url: url.trim(), ...(path ? { path } : {}), refine }), result => {
    if (result.draft) {
      if (result.refineError) toast.error(`提炼未成功，已保留原文：${result.refineError}`);
      else if (result.refined) toast.success('已用默认文本模型提炼为中文规则，请检查后保存');
      onDraft(result.draft);
      return;
    }
    setPreview(result);
  });
  return <Dialog open onClose={onClose} title="从 GitHub 导入 SKILL.md" size="md" footer={
    <div className="flex justify-end gap-2">
      <button type="button" onClick={onClose} className="btn-ghost px-4 py-2 text-sm">取消</button>
      <button type="button" disabled={request.loading || !url.trim()} onClick={() => void fetchPreview()} className="btn-primary flex items-center gap-1.5 px-4 py-2 text-sm"><Github size={14} />{request.loading ? '读取中…' : '读取'}</button>
    </div>
  }>
    <div className="space-y-4 p-5 text-sm">
      <label className="block"><span className="mb-1 block text-xs">公开仓库、目录或 SKILL.md 地址</span>
        <input className="input-field font-mono text-xs" value={url} onChange={event => { setUrl(event.target.value); setPreview(null); }} placeholder="https://github.com/owner/repo/tree/main/skills/product-photo" />
      </label>
      <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5" checked={refine} onChange={event => setRefine(event.target.checked)} />
        <span>用默认文本模型提炼成中文创作规则（去掉安装步骤、命令、地址和密钥类内容）。第三方内容只作为数据处理，导入后默认停用，确认后再启用。</span>
      </label>
      {preview?.candidates.length ? <div className="space-y-1.5">
        <p className="text-xs">该地址包含 {preview.candidates.length} 个 Skill（已固定到 commit {preview.ref.slice(0, 7)}），选择一个：</p>
        <div className="max-h-64 space-y-1 overflow-y-auto">{preview.candidates.map(candidate => <button key={candidate.path} type="button" disabled={request.loading}
          onClick={() => void fetchPreview(candidate.path)} className="w-full rounded-md border border-surface-border/60 px-3 py-2 text-left hover:border-[var(--theme-primary)]">
          <span className="block text-xs font-medium">{candidate.name}</span><span className="block font-mono text-[10px] opacity-70">{candidate.path}</span>
        </button>)}</div>
      </div> : null}
      <p className="text-[11px] opacity-80">服务器需要能访问 api.github.com 与 raw.githubusercontent.com；国内服务器请先在「站点设置」配置全局出站代理。</p>
      <RequestFeedback request={request} label="GitHub 读取" />
    </div>
  </Dialog>;
}
