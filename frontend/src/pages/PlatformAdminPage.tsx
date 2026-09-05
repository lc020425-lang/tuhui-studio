import { useEffect, useState } from 'react';
import { Globe2, Pencil, Plus, Save, ToggleLeft, ToggleRight, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { CommercePlatform, createCommercePlatform, getAdminCommercePlatforms, updateCommercePlatform } from '../api';

export function PlatformAdminPage(){
  const [items,setItems]=useState<CommercePlatform[]>([]),[editing,setEditing]=useState<CommercePlatform|null>(null),[creating,setCreating]=useState(false);
  const [name,setName]=useState(''),[description,setDescription]=useState(''),[sortOrder,setSortOrder]=useState(0),[saving,setSaving]=useState(false);
  const load=()=>getAdminCommercePlatforms().then(setItems).catch(e=>toast.error(e.message)); useEffect(()=>{void load()},[]);
  const open=(item?:CommercePlatform)=>{setCreating(!item);setEditing(item||null);setName(item?.name||'');setDescription(item?.description||'');setSortOrder(item?.sortOrder||0)};
  const save=async()=>{setSaving(true);try{if(editing)await updateCommercePlatform(editing.id,{name,description,sortOrder,isActive:editing.isActive,rules:editing.rules,rulesVersion:editing.rulesVersion});else await createCommercePlatform({name,description,sortOrder});setEditing(null);setCreating(false);await load();toast.success('平台已保存')}catch(e:any){toast.error(e.message)}finally{setSaving(false)}};
  const toggle=async(item:CommercePlatform)=>{try{await updateCommercePlatform(item.id,{name:item.name,description:item.description,sortOrder:item.sortOrder,isActive:!item.isActive,rules:item.rules,rulesVersion:item.rulesVersion});await load()}catch(e:any){toast.error(e.message)}};
  return <div className="voz-page"><div className="voz-page-heading"><div><p className="voz-kicker">ADMIN</p><h1>平台管理</h1><p>平台由管理员维护；停用后不影响历史出图方案。</p></div><button className="voz-primary" onClick={()=>open()}><Plus size={16}/>新增平台</button></div>
    {(creating||editing)&&<section className="voz-admin-editor"><header><strong>{editing?'编辑平台':'新增平台'}</strong><button onClick={()=>{setEditing(null);setCreating(false)}}><X size={16}/></button></header><label>平台名称<input value={name} maxLength={80} onChange={e=>setName(e.target.value)}/></label><label>平台说明<textarea value={description} maxLength={2000} onChange={e=>setDescription(e.target.value)}/></label><label>显示排序<input type="number" min={0} max={10000} value={sortOrder} onChange={e=>setSortOrder(Number(e.target.value))}/></label><button className="voz-primary" disabled={saving||!name.trim()} onClick={()=>void save()}><Save size={15}/>{saving?'保存中…':'保存平台'}</button></section>}
    <div className="voz-platform-list">{items.map(item=><article key={item.id}><span><Globe2 size={19}/></span><div><strong>{item.name}</strong><small>{item.description||'暂无说明'} · 规范 v{item.rulesVersion}</small></div><em className={item.isActive?'on':''}>{item.isActive?'已启用':'已停用'}</em><button onClick={()=>open(item)}><Pencil size={15}/>编辑</button><button onClick={()=>void toggle(item)}>{item.isActive?<ToggleRight size={20}/>:<ToggleLeft size={20}/>} {item.isActive?'停用':'启用'}</button></article>)}</div>
    {!items.length&&<div className="voz-empty"><Globe2 size={36}/><strong>暂无平台</strong><span>先新增平台，运营才能创建平台出图方案。</span></div>}
  </div>
}
