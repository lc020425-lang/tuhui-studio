import { useCallback, useEffect, useState } from 'react';
import { Download, Image, RefreshCw, Search } from 'lucide-react';
import toast from 'react-hot-toast';
import { GalleryImage, getGallery } from '../api';

export function AssetsPage() {
  const [items, setItems] = useState<GalleryImage[]>([]); const [query, setQuery] = useState(''); const [loading, setLoading] = useState(false);
  const load = useCallback(async () => { setLoading(true); try { setItems((await getGallery({ limit: 80, search: query || undefined })).items); } catch (e:any) { toast.error(e.message); } finally { setLoading(false); } }, [query]);
  useEffect(() => { const t = setTimeout(() => void load(), 250); return () => clearTimeout(t); }, [load]);
  return <div className="voz-page voz-assets"><div className="voz-page-heading"><div><p className="voz-kicker">ASSETS</p><h1>资产</h1><p>集中查看已保存的生成图片，之后可通过 @资产 引用到创作方案。</p></div><button className="voz-secondary" onClick={() => void load()}><RefreshCw size={16}/>刷新</button></div>
    <div className="voz-toolbar"><label><Search size={16}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索提示词或标签"/></label><span>{loading?'加载中…':`${items.length} 项`}</span></div>
    <div className="voz-asset-grid">{items.map(item=><article key={item.id} className="voz-asset-card"><button onClick={()=>window.open(item.imageUrl,'_blank')}><img src={item.thumbnailUrl||item.imageUrl} alt={item.prompt}/></button><div><strong>{item.prompt||'未命名图片'}</strong><span>{item.width}×{item.height} · {item.provider}</span><a href={item.imageUrl} download><Download size={14}/>下载</a></div></article>)}</div>
    {!loading&&!items.length&&<div className="voz-empty"><Image size={36}/><strong>暂无可用资产</strong><span>在创作工作台保存图片后，会出现在这里。</span></div>}
  </div>;
}
