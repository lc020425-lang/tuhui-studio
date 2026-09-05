import { useEffect, useMemo, useState } from 'react';
import type { ModelTrendResponse } from '../../api';

type RechartsModule = typeof import('recharts');

let cachedRecharts: RechartsModule | null = null;

async function loadRecharts(): Promise<RechartsModule> {
  if (cachedRecharts) return cachedRecharts;
  const mod = await import('recharts');
  cachedRecharts = mod;
  return mod;
}

const COLORS = ['#2563eb', '#10b981', '#f97316', '#a855f7', '#ec4899', '#06b6d4', '#eab308', '#ef4444'];

export function UsageTrendChart({ data }: { data: ModelTrendResponse }) {
  const [Recharts, setRecharts] = useState<RechartsModule | null>(cachedRecharts);
  const [selected, setSelected] = useState<string[]>(() => data.models.slice(0, 8).map(model => model.key));

  useEffect(() => {
    if (!Recharts) void loadRecharts().then(setRecharts);
  }, [Recharts]);

  useEffect(() => {
    setSelected(current => {
      const available = new Set(data.models.map(model => model.key));
      const retained = current.filter(key => available.has(key));
      return retained.length > 0 ? retained.slice(0, 8) : data.models.slice(0, 8).map(model => model.key);
    });
  }, [data]);

  const chartData = useMemo(() => {
    const days: string[] = [];
    const cursor = new Date(`${data.range.start}T00:00:00`);
    const end = new Date(`${data.range.end}T00:00:00`);
    while (cursor <= end) {
      days.push([cursor.getFullYear(), String(cursor.getMonth() + 1).padStart(2, '0'), String(cursor.getDate()).padStart(2, '0')].join('-'));
      cursor.setDate(cursor.getDate() + 1);
    }
    const byDate = new Map(days.map(date => {
      const row = { date: date.slice(5) } as Record<string, string | number>;
      for (const model of data.models) {
        row[`${model.key}:generated`] = 0;
        row[`${model.key}:kept`] = 0;
      }
      return [date, row] as const;
    }));
    for (const point of data.points) {
      const key = `${point.provider}::${point.model}`;
      const row = byDate.get(point.date);
      if (!row) continue;
      row[`${key}:generated`] = point.generated;
      row[`${key}:kept`] = point.kept;
    }
    return Array.from(byDate.values());
  }, [data]);

  const toggleModel = (key: string) => setSelected(current => current.includes(key)
    ? current.filter(item => item !== key)
    : current.length < 8 ? [...current, key] : current);

  if (!Recharts || data.models.length === 0) {
    return <div className="flex h-[280px] items-center justify-center text-sm" style={{ color: 'var(--theme-text-subtle)' }}>{data.models.length === 0 ? '该时间范围暂无成功生图记录' : '加载图表组件...'}</div>;
  }

  const { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, Legend, CartesianGrid } = Recharts as any;
  const chosenModels = data.models.filter(model => selected.includes(model.key));
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2">
      {data.models.map(model => {
        const active = selected.includes(model.key);
        const color = COLORS[data.models.indexOf(model) % COLORS.length];
        return <button key={model.key} type="button" onClick={() => toggleModel(model.key)} className={`rounded-full border px-3 py-1.5 text-xs transition ${active ? 'border-transparent text-white' : 'border-surface-border opacity-55'}`} style={active ? { background: color } : undefined} title={active ? '点击隐藏' : selected.length >= 8 ? '最多同时显示 8 个模型' : '点击显示'}>{model.providerLabel} / {model.model} · {model.generated}/{model.kept}</button>;
      })}
    </div>
    <ResponsiveContainer width="100%" height={320}>
      <LineChart data={chartData} margin={{ top: 8, right: 20, left: 0, bottom: 8 }}>
        <CartesianGrid stroke="var(--theme-border)" strokeOpacity={0.35} vertical={false} />
        <XAxis dataKey="date" tick={{ fill: 'var(--theme-text-subtle)', fontSize: 11 }} axisLine={false} tickLine={false} />
        <YAxis allowDecimals={false} tick={{ fill: 'var(--theme-text-subtle)', fontSize: 11 }} axisLine={false} tickLine={false} />
        <Tooltip contentStyle={{ background: 'var(--theme-panel)', border: '1px solid var(--theme-border)', borderRadius: '8px', color: 'var(--theme-text)', boxShadow: '0 6px 18px rgba(0,0,0,0.18)' }} />
        <Legend wrapperStyle={{ fontSize: 11, paddingTop: 12 }} />
        {chosenModels.flatMap(model => {
          const index = data.models.findIndex(item => item.key === model.key);
          const color = COLORS[index % COLORS.length];
          const label = `${model.providerLabel}/${model.model}`;
          return [
            <Line key={`${model.key}:generated`} type="monotone" dataKey={`${model.key}:generated`} stroke={color} strokeWidth={2.2} dot={false} connectNulls name={`${label} · 生成`} />,
            <Line key={`${model.key}:kept`} type="monotone" dataKey={`${model.key}:kept`} stroke={color} strokeWidth={2} strokeDasharray="6 4" dot={false} connectNulls name={`${label} · 保存`} />,
          ];
        })}
      </LineChart>
    </ResponsiveContainer>
    <p className="text-xs" style={{ color: 'var(--theme-text-muted)' }}>实线为生成成功张数（按生成日期），同色虚线为保存张数（按实际保存日期）。最多同时显示 8 个模型。</p>
  </div>;
}
