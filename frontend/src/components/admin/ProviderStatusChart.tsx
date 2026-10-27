import { useId } from 'react';

interface ProviderStatus {
  provider: string;
  isActive: boolean | number;
}

interface ProviderStatusChartProps {
  providers: ProviderStatus[];
}

/**
 * 轻量条形图：每个渠道一根柱，柱高表示是否启用。
 * 原实现用 recharts 按需加载（约 135 kB gzip），这里用原生 SVG 实现，零依赖。
 */
export function ProviderStatusChart({ providers }: ProviderStatusChartProps) {
  const titleId = useId();

  if (providers.length === 0) {
    return (
      <div className="flex h-[160px] items-center justify-center text-sm" style={{ color: 'var(--theme-text-subtle)' }}>
        暂无渠道数据
      </div>
    );
  }

  const height = 160;
  const axisHeight = 22;
  const plotHeight = height - axisHeight;
  const slot = Math.max(28, Math.min(72, Math.floor(640 / providers.length)));
  const barWidth = Math.max(14, Math.round(slot * 0.5));
  const width = slot * providers.length;

  return (
    <div className="w-full overflow-hidden" style={{ height }}>
      <svg
        role="img"
        aria-labelledby={titleId}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        width="100%"
        height={height}
      >
        <title id={titleId}>渠道启用状态</title>
        {providers.map((provider, index) => {
          const active = Boolean(provider.isActive);
          const barHeight = active ? plotHeight - 8 : 3;
          const x = index * slot + (slot - barWidth) / 2;
          const y = plotHeight - barHeight;
          return (
            <g key={provider.provider}>
              <rect
                x={x}
                y={y}
                width={barWidth}
                height={barHeight}
                rx={4}
                fill={active ? 'var(--theme-primary)' : 'var(--theme-border)'}
              >
                <title>{`${provider.provider}：${active ? '已启用' : '未启用'}`}</title>
              </rect>
              <text
                x={index * slot + slot / 2}
                y={height - 6}
                textAnchor="middle"
                fontSize={11}
                fill="var(--theme-text-subtle)"
              >
                {provider.provider.length > 8 ? `${provider.provider.slice(0, 7)}…` : provider.provider}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
