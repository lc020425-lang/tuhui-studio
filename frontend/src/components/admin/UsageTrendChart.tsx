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

const COLORS = ['var(--admin-chart-1, #6d63ff)', 'var(--admin-chart-2, #18856e)', 'var(--admin-chart-3, #b97535)', '#b25c81', '#4784b5', '#a88b34', '#827a6c', '#ca6e60'];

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

  const { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid } = Recharts;
  const chosenModels = data.models.filter(model => selected.includes(model.key));
  const displayLabel = (model: ModelTrendResponse['models'][number]) => {
    if (data.models.filter(item => item.model === model.model).length < 2) return model.model;
    const provider = model.providerLabel.startsWith('custom-') ? model.provider.slice(-6) : model.providerLabel;
    return model.model + ' / ' + provider;
  };
  return <div className="admin-usage-chart">
    <div className="admin-chart-models" aria-label="选择展示的模型">
      {data.models.map((model, index) => {
        const active = selected.includes(model.key);
        const color = COLORS[index % COLORS.length];
        return <button key={model.key} type="button" onClick={() => toggleModel(model.key)} aria-pressed={active}
          disabled={!active && selected.length >= 8}
          className={'admin-chart-model' + (active ? ' active' : '')}
          title={model.providerLabel + ' / ' + model.model + '；生成 ' + model.generated + ' 张，保存 ' + model.kept + ' 张；' + (active ? '点击隐藏' : selected.length >= 8 ? '最多同时显示 8 个模型' : '点击显示')}>
          <span className="admin-chart-swatch" style={{ backgroundColor: color }} aria-hidden="true" />
          <span>{displayLabel(model)}</span><strong>{model.generated.toLocaleString('zh-CN')}</strong>
        </button>;
      })}
    </div>
    <div className="admin-chart-legend"><span><i />生成成功</span><span><i className="dashed" />已保存</span></div>
    {chosenModels.length ? <ResponsiveContainer width="100%" height={248}>
      <LineChart data={chartData} margin={{ top: 12, right: 12, left: 0, bottom: 10 }}>
        <CartesianGrid stroke="var(--theme-border)" strokeDasharray="3 5" vertical={false} />
        <XAxis dataKey="date" minTickGap={24} tickMargin={10} tick={{ fill: 'var(--theme-text-subtle)', fontSize: 11 }} axisLine={false} tickLine={false} />
        <YAxis width={32} tickMargin={8} allowDecimals={false} tick={{ fill: 'var(--theme-text-subtle)', fontSize: 11 }} axisLine={false} tickLine={false} />
        <Tooltip contentStyle={{ background: 'var(--theme-panel)', border: '1px solid var(--theme-border)', borderRadius: 12, color: 'var(--theme-text)', fontSize: 12, padding: '12px 16px' }} />
        {chosenModels.flatMap(model => {
          const index = data.models.findIndex(item => item.key === model.key);
          const color = COLORS[index % COLORS.length];
          const label = displayLabel(model);
          return [
            <Line key={model.key + ':generated'} type="monotone" dataKey={model.key + ':generated'} stroke={color} strokeWidth={2.5} dot={false} activeDot={{ r: 5, strokeWidth: 3, stroke: 'var(--theme-panel)' }} connectNulls name={label + ' · 生成'} />,
            <Line key={model.key + ':kept'} type="monotone" dataKey={model.key + ':kept'} stroke={color} strokeWidth={1.8} strokeDasharray="5 5" dot={false} connectNulls name={label + ' · 保存'} />,
          ];
        })}
      </LineChart>
    </ResponsiveContainer> : <div className="operations-empty"><p>选择上方模型查看趋势</p></div>}
    <p className="admin-chart-note">生成按生成日期统计，保存按实际保存日期统计。最多展示 8 个模型。</p>
  </div>;
}
