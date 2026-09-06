import { useEffect, useMemo, useState } from 'react';
import { FolderKanban, LockKeyhole, Plus, Search, Sparkles } from 'lucide-react';
import toast from 'react-hot-toast';
import { createProductProject, getProductProjects, ProductProject } from '../api';
import { useNavigate } from 'react-router-dom';

export function ProjectsPage() {
  const [items, setItems] = useState<ProductProject[]>([]);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [sku, setSku] = useState(''); const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<'internal' | 'private'>('internal');
  const navigate = useNavigate();
  const load = () => getProductProjects().then(r => setItems(r.items)).catch(e => toast.error(e.message));
  useEffect(() => { void load(); }, []);
  const filtered = useMemo(() => items.filter(item => `${item.sku} ${item.name}`.toLowerCase().includes(query.toLowerCase())), [items, query]);
  const submit = async () => {
    try { const item = await createProductProject({ sku, name, visibility }); setCreating(false); setSku(''); setName(''); await load(); navigate(`/create?projectId=${item.id}`); }
    catch (e: any) { toast.error(e.message); }
  };
  return <div className="voz-page">
    <div className="voz-page-heading"><div><p className="voz-kicker">PROJECTS</p><h1>产品项目</h1><p>一个 SKU 一个项目，平台与出图方案作为项目属性管理。</p></div><button className="voz-primary" onClick={() => setCreating(true)}><Plus size={16}/>新建项目</button></div>
    <div className="voz-toolbar"><label><Search size={16}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索 SKU 或项目名称" /></label><span>{items.length} 个项目</span></div>
    {creating && <section className="voz-inline-form"><input value={sku} onChange={e => setSku(e.target.value)} placeholder="SKU（唯一）"/><input value={name} onChange={e => setName(e.target.value)} placeholder="产品名称"/><select value={visibility} onChange={e => setVisibility(e.target.value as any)}><option value="internal">内部共享</option><option value="private">私有</option></select><button onClick={() => void submit()} disabled={!sku.trim() || !name.trim()}>创建并进入</button><button className="voz-quiet" onClick={() => setCreating(false)}>取消</button></section>}
    <div className="voz-project-grid">{filtered.map(item => <button key={item.id} className="voz-project-card" onClick={() => navigate(`/create?projectId=${item.id}`)}><span className="voz-project-icon"><FolderKanban size={21}/></span><strong>{item.name}</strong><small>{item.sku}</small><div><span>{item.visibility === 'private' ? <><LockKeyhole size={13}/>私有</> : '内部共享'}</span><span><Sparkles size={13}/>开始创作</span></div></button>)}</div>
    {!filtered.length && <div className="voz-empty"><FolderKanban size={36}/><strong>还没有产品项目</strong><span>创建 SKU 项目后开始规划不同平台的商品图片。</span></div>}
  </div>;
}
