import { useEffect, useMemo, useRef, useState } from 'react';
import type { ModelTrendResponse } from '../../api';

const COLORS = ['var(--admin-chart-1, #6d63ff)', 'var(--admin-chart-2, #18856e)', 'var(--admin-chart-3, #b97535)', '#b25c81', '#4784b5', '#a88b34', '#827a6c', '#ca6e60'];

const CHART_HEIGHT = 248;
const PAD = { top: 12, right: 12, bottom: 26, left: 36 };

/** 用 ResizeObserver 跟踪容器宽度，SVG 按真实像素坐标绘制，避免 viewBox 拉伸导致文字变形。 */
function useContainerWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(entries => {
      const next = entries[0]?.contentRect.width ?? 0;
      setWidth(Math.max(0, Math.floor(next)));
    });
    observer.observe(node);
    setWidth(Math.max(0, Math.floor(node.getBoundingClientRect().width)));
    return () => observer.disconnect();
  }, []);

  return { ref, width };
}

/**
 * 多模型趋势折线图。原实现依赖 recharts（约 135 kB gzip），这里用原生 SVG 重写，
 * 保留模型选择、双序列（生成/保存）、网格、坐标轴与悬浮提示。
 */
export function UsageTrendChart({ data }: { data: ModelTrendResponse }) {
  const [selected, setSelected] = useState<string[]>(() => data.models.slice(0, 8).map(model => model.key));
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const { ref, width } = useContainerWidth();

  const effectiveSelected = useMemo(() => {
    const available = new Set(data.models.map(model => model.key));
    const retained = selected.filter(key => available.has(key));
    return retained.length > 0 ? retained.slice(0, 8) : data.models.slice(0, 8).map(model => model.key);
  }, [data.models, selected]);

  const chartData = useMemo(() => {
    const days: string[] = [];
    const cursor = new Date(`${data.range.start}T00:00:00`);
    const end = new Date(`${data.range.end}T00:00:00`);
    while (cursor <= end) {
      days.push([cursor.getFullYear(), String(cursor.getMonth() + 1).padStart(2, '0'), String(cursor.getDate()).padStart(2, '0')].join('-'));
      cursor.setDate(cursor.getDate() + 1);
    }
    const byDate = new Map(days.map(date => {
      const row = { date: date.slice(5), fullDate: date } as Record<string, string | number>;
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

  const toggleModel = (key: string) => setSelected(() => effectiveSelected.includes(key)
    ? effectiveSelected.filter(item => item !== key)
    : effectiveSelected.length < 8 ? [...effectiveSelected, key] : effectiveSelected);

  const displayLabel = (model: ModelTrendResponse['models'][number]) => {
    if (data.models.filter(item => item.model === model.model).length < 2) return model.model;
    const provider = model.providerLabel.startsWith('custom-') ? model.provider.slice(-6) : model.providerLabel;
    return model.model + ' / ' + provider;
  };

  if (data.models.length === 0) {
    return <div className="flex h-[280px] items-center justify-center text-sm" style={{ color: 'var(--theme-text-subtle)' }}>该时间范围暂无成功生图记录</div>;
  }

  const chosenModels = data.models.filter(model => effectiveSelected.includes(model.key));

  const plotWidth = Math.max(0, width - PAD.left - PAD.right);
  const plotHeight = CHART_HEIGHT - PAD.top - PAD.bottom;
  const pointCount = chartData.length;

  const maxValue = Math.max(
    1,
    ...chartData.flatMap(row => chosenModels.flatMap(model => [
      Number(row[`${model.key}:generated`] ?? 0),
      Number(row[`${model.key}:kept`] ?? 0),
    ])),
  );
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(ratio => Math.round(maxValue * ratio));

  const xAt = (index: number) => pointCount <= 1
    ? PAD.left + plotWidth / 2
    : PAD.left + (plotWidth * index) / (pointCount - 1);
  const yAt = (value: number) => PAD.top + plotHeight - (value / maxValue) * plotHeight;

  const labelStep = Math.max(1, Math.ceil(pointCount / Math.max(2, Math.floor(plotWidth / 64))));
  const hoveredRow = hoverIndex !== null ? chartData[hoverIndex] : null;

  const handleMove = (event: React.MouseEvent<SVGSVGElement>) => {
    if (pointCount === 0 || plotWidth <= 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const relative = event.clientX - rect.left - PAD.left;
    const index = pointCount <= 1 ? 0 : Math.round((relative / plotWidth) * (pointCount - 1));
    setHoverIndex(Math.min(pointCount - 1, Math.max(0, index)));
  };

  return <div className="admin-usage-chart">
    <div className="admin-chart-models" aria-label="选择展示的模型">
      {data.models.map((model, index) => {
        const active = effectiveSelected.includes(model.key);
        const color = COLORS[index % COLORS.length];
        return <button key={model.key} type="button" onClick={() => toggleModel(model.key)} aria-pressed={active}
          disabled={!active && effectiveSelected.length >= 8}
          className={'admin-chart-model' + (active ? ' active' : '')}
          title={model.providerLabel + ' / ' + model.model + '；生成 ' + model.generated + ' 张，保存 ' + model.kept + ' 张；' + (active ? '点击隐藏' : effectiveSelected.length >= 8 ? '最多同时显示 8 个模型' : '点击显示')}>
          <span className="admin-chart-swatch" style={{ backgroundColor: color }} aria-hidden="true" />
          <span>{displayLabel(model)}</span><strong>{model.generated.toLocaleString('zh-CN')}</strong>
        </button>;
      })}
    </div>
    <div className="admin-chart-legend"><span><i />生成成功</span><span><i className="dashed" />已保存</span></div>
    {chosenModels.length ? <div ref={ref} className="relative w-full" style={{ height: CHART_HEIGHT }}>
      {width > 0 && <svg
        width="100%"
        height={CHART_HEIGHT}
        role="img"
        aria-label="模型生成与保存趋势"
        onMouseMove={handleMove}
        onMouseLeave={() => setHoverIndex(null)}
      >
        {yTicks.map(value => (
          <g key={`tick-${value}`}>
            <line x1={PAD.left} x2={PAD.left + plotWidth} y1={yAt(value)} y2={yAt(value)} stroke="var(--theme-border)" strokeDasharray="3 5" />
            <text x={PAD.left - 8} y={yAt(value) + 4} textAnchor="end" fontSize={11} fill="var(--theme-text-subtle)">{value}</text>
          </g>
        ))}
        {chartData.map((row, index) => index % labelStep === 0 ? (
          <text key={`x-${row.fullDate}`} x={xAt(index)} y={CHART_HEIGHT - 8} textAnchor="middle" fontSize={11} fill="var(--theme-text-subtle)">{row.date}</text>
        ) : null)}
        {chosenModels.map(model => {
          const colorIndex = data.models.findIndex(item => item.key === model.key);
          const color = COLORS[colorIndex % COLORS.length];
          const generated = chartData.map((row, index) => `${xAt(index)},${yAt(Number(row[`${model.key}:generated`] ?? 0))}`).join(' ');
          const kept = chartData.map((row, index) => `${xAt(index)},${yAt(Number(row[`${model.key}:kept`] ?? 0))}`).join(' ');
          return <g key={model.key}>
            <polyline points={generated} fill="none" stroke={color} strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
            <polyline points={kept} fill="none" stroke={color} strokeWidth={1.8} strokeDasharray="5 5" strokeLinejoin="round" strokeLinecap="round" />
          </g>;
        })}
        {hoverIndex !== null && pointCount > 0 && (
          <line x1={xAt(hoverIndex)} x2={xAt(hoverIndex)} y1={PAD.top} y2={PAD.top + plotHeight} stroke="var(--theme-border)" strokeWidth={1} />
        )}
      </svg>}
      {hoveredRow && chosenModels.length > 0 && (
        <div
          className="pointer-events-none absolute z-10 rounded-xl border px-3 py-2 text-xs shadow-lg"
          style={{
            left: Math.min(Math.max(xAt(hoverIndex ?? 0) - 70, 0), Math.max(0, width - 180)),
            top: 4,
            background: 'var(--theme-panel)',
            borderColor: 'var(--theme-border)',
            color: 'var(--theme-text)',
          }}
        >
          <div className="mb-1 font-semibold">{hoveredRow.fullDate}</div>
          {chosenModels.map(model => {
            const colorIndex = data.models.findIndex(item => item.key === model.key);
            return <div key={model.key} className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: COLORS[colorIndex % COLORS.length] }} />
              <span>{displayLabel(model)}</span>
              <span className="opacity-70">生成 {hoveredRow[`${model.key}:generated`]} / 保存 {hoveredRow[`${model.key}:kept`]}</span>
            </div>;
          })}
        </div>
      )}
    </div> : <div className="operations-empty"><p>选择上方模型查看趋势</p></div>}
    <p className="admin-chart-note">生成按生成日期统计，保存按实际保存日期统计。最多展示 8 个模型。</p>
  </div>;
}
