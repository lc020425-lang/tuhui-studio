import { useState, useEffect } from 'react';

interface ProviderStatus {
  provider: string;
  isActive: boolean | number;
}

interface ProviderStatusChartProps {
  providers: ProviderStatus[];
}

type RechartsModule = typeof import('recharts');

let cachedRecharts: RechartsModule | null = null;

async function loadRecharts(): Promise<RechartsModule> {
  if (cachedRecharts) return cachedRecharts;
  const mod = await import('recharts');
  cachedRecharts = mod;
  return mod;
}

export function ProviderStatusChart({ providers }: ProviderStatusChartProps) {
  const [Recharts, setRecharts] = useState<RechartsModule | null>(cachedRecharts);

  useEffect(() => {
    if (!Recharts && providers.length > 0) {
      void loadRecharts().then(setRecharts);
    }
  }, [Recharts, providers.length]);

  if (!Recharts || providers.length === 0) {
    return (
      <div className="h-[160px] flex items-center justify-center text-sm" style={{ color: 'var(--theme-text-subtle)' }}>
        加载图表组件...
      </div>
    );
  }

  const { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip } = Recharts as any;

  return (
    <ResponsiveContainer width="100%" height={160}>
      <BarChart data={providers as any}>
        <XAxis dataKey="provider" tick={{ fill: 'var(--theme-text-subtle)', fontSize: 12 }} axisLine={false} tickLine={false} />
        <YAxis hide />
        <Tooltip contentStyle={{ background: 'var(--theme-panel)', border: '1px solid var(--theme-border)', borderRadius: '6px', color: 'var(--theme-text)', boxShadow: '0 6px 18px rgba(0,0,0,0.18)' }} />
        <Bar dataKey="isActive" fill="var(--theme-primary)" radius={[4, 4, 0, 0]} name="启用" />
      </BarChart>
    </ResponsiveContainer>
  );
}
