import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { getPaidImageReviews, resolvePaidImageReview } from '../../api';
export function PaidImageReviews() {
  const [items,setItems]=useState<Array<{id:string;model:string;requestId:string|null}>>([]);
  const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  const load=()=>getPaidImageReviews().then(r=>{setItems(r.items);setError('')}).catch(()=>setError('待核对生成任务加载失败'));
  useEffect(()=>{void load()},[]);
  const resolve=async(id:string,decision:'confirmed_no_charge'|'confirmed_charged_unrecoverable')=>{
    if(busy)return;
    const evidence=window.prompt('填写上游账单或查单核对依据（至少12字，不得填写密钥）。此操作不重新生成。');
    if(!evidence)return;
    if(evidence.trim().length<12){toast.error('核对依据至少12字');return;}
    if(!window.confirm(decision==='confirmed_no_charge'?'确认已核实上游未收费？将仅释放本平台额度，不生成新图片。':'确认上游已收费且结果无法恢复？将结束任务，不退额度、不重新生成。'))return;
    setBusy(true);try{await resolvePaidImageReview(id,{decision,evidence});await load();toast.success('核对已记录')}catch{toast.error('核对失败或已被他人处理，请刷新后检查')}finally{setBusy(false)};
  };
  if(!items.length&&!error)return null;
  return <section className="card p-4" aria-label="生成受理待核对">
    <h3>生成受理待核对</h3><p>先核对上游账单与原请求编号；不得根据超时或HTTP错误推断是否收费。</p>
    {error&&<p role="alert">{error}</p>}<button type="button" onClick={()=>void load()}>刷新核对列表</button>
    {items.map(item=><div key={item.id} className="border-t p-3"><p>{item.model} · {item.id}</p><p>上游幂等请求号：{item.requestId||'历史任务未记录'}</p>
      <button type="button" disabled={busy} onClick={()=>void resolve(item.id,'confirmed_no_charge')}>已核实未收费，释放额度</button>
      <button type="button" disabled={busy} onClick={()=>void resolve(item.id,'confirmed_charged_unrecoverable')}>已收费且结果无法恢复，结束任务</button>
    </div>)}
  </section>;
}
