import { useEffect, useState } from 'react';
import { Globe2, Pencil, Plus, Save, ToggleLeft, ToggleRight, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { adminError } from '../components/admin/adminRequests';
import { PageToolbar } from '../components/layout/PageToolbar';
import { CommercePlatform, createCommercePlatform, getAdminCommercePlatforms, updateCommercePlatform } from '../api';

export function PlatformAdminPage(){
  const [items,setItems]=useState<CommercePlatform[]>([]),[editing,setEditing]=useState<CommercePlatform|null>(null),[creating,setCreating]=useState(false);
  const [name,setName]=useState(''),[description,setDescription]=useState(''),[sortOrder,setSortOrder]=useState(0),[saving,setSaving]=useState(false);
  const load=()=>getAdminCommercePlatforms().then(setItems).catch(e=>toast.error(e.message)); useEffect(()=>{void load()},[]);
  const open=(item?:CommercePlatform)=>{setCreating(!item);setEditing(item||null);setName(item?.name||'');setDescription(item?.description||'');setSortOrder(item?.sortOrder||0)};
  const save=async()=>{setSaving(true);try{if(editing)await updateCommercePlatform(editing.id,{name,description,sortOrder,isActive:editing.isActive,rules:editing.rules,rulesVersion:editing.rulesVersion});else await createCommercePlatform({name,description,sortOrder});setEditing(null);setCreating(false);await load();toast.success('平台已保存')}catch(e){toast.error(adminError(e))}finally{setSaving(false)}};
  const toggle=async(item:CommercePlatform)=>{try{await updateCommercePlatform(item.id,{name:item.name,description:item.description,sortOrder:item.sortOrder,isActive:!item.isActive,rules:item.rules,rulesVersion:item.rulesVersion});await load()}catch(e){toast.error(adminError(e))}};
  return (
    <div className="page grid gap-5">
      <PageToolbar>
        <button type="button" className="btn-primary btn-sm" onClick={() => open()}><Plus size={16} />新增平台</button>
      </PageToolbar>
      <p className="text-sm text-[var(--fg-muted)]">平台由管理员维护；停用后不影响历史出图方案。</p>
      {(creating || editing) && (
        <section className="panel w-full max-w-2xl">
          <header className="panel-header"><h2 className="section-title">{editing ? '编辑平台' : '新增平台'}</h2><button type="button" className="icon-btn" aria-label="关闭平台编辑" onClick={() => { setEditing(null); setCreating(false); }}><X size={16} /></button></header>
          <div className="grid gap-4 p-5">
            <label className="field"><span className="field-label">平台名称</span><input className="input-field" value={name} maxLength={80} onChange={event => setName(event.target.value)} /></label>
            <label className="field"><span className="field-label">平台说明</span><textarea className="input-field" value={description} maxLength={2000} onChange={event => setDescription(event.target.value)} /></label>
            <label className="field"><span className="field-label">显示排序</span><input className="input-field" type="number" min={0} max={10000} value={sortOrder} onChange={event => setSortOrder(Number(event.target.value))} /></label>
            <button type="button" className="btn-primary justify-self-start" disabled={saving || !name.trim()} onClick={() => void save()}><Save size={15} />{saving ? '保存中…' : '保存平台'}</button>
          </div>
        </section>
      )}
      <div className="grid gap-3">
        {items.map(item => (
          <article key={item.id} className="panel flex flex-wrap items-center gap-3 p-4">
            <Globe2 size={20} className="shrink-0 text-[var(--fg-subtle)]" />
            <div className="min-w-0 flex-1"><h2 className="section-title break-words">{item.name}</h2><p className="mt-1 text-xs text-[var(--fg-muted)] break-words">{item.description || '暂无说明'} · 规范 v{item.rulesVersion}</p></div>
            <span className={'badge' + (item.isActive ? ' badge-success' : '')}>{item.isActive ? '已启用' : '已停用'}</span>
            <button type="button" className="btn-ghost btn-sm" onClick={() => open(item)}><Pencil size={15} />编辑</button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => void toggle(item)}>{item.isActive ? <ToggleRight size={20} /> : <ToggleLeft size={20} />}{item.isActive ? '停用' : '启用'}</button>
          </article>
        ))}
      </div>
      {!items.length && <div className="empty-state py-20"><span className="empty-state-icon"><Globe2 size={24} /></span><h2 className="empty-state-title">暂无平台</h2><p className="empty-state-text">先新增平台，运营才能创建平台出图方案。</p></div>}
    </div>
  );
}
