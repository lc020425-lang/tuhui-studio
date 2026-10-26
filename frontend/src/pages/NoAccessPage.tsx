import { ShieldX } from 'lucide-react';

export function NoAccessPage() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center px-6 text-center">
      <div>
        <ShieldX size={34} className="mx-auto" style={{ color: 'var(--theme-primary-soft)' }} />
        <h1 className="mt-4 text-lg font-semibold" style={{ color: 'var(--theme-text)' }}>当前账户暂无可用功能</h1>
        <p className="mt-2 text-sm" style={{ color: 'var(--theme-text-muted)' }}>请联系管理员为此账户分配使用权限。</p>
      </div>
    </div>
  );
}
