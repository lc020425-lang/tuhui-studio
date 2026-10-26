import { ExternalLink } from 'lucide-react';

const GALLERY_URL = 'https://prompt.qqsrc.com/gallery?cat=%E4%BA%A7%E5%93%81%E7%94%B5%E5%95%86';

export function PromptReferenceSection({ className = '', headingLevel = 3 }: { className?: string; headingLevel?: 2 | 3 }) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  return (
    <section aria-label="外部提示词参考" className={className}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <Heading className="text-sm font-semibold text-[var(--theme-text)]">产品电商提示词参考</Heading>
          <p className="mt-1 text-xs text-[var(--theme-text-muted)]">水仙的 AI 提示词 · 产品电商分类</p>
        </div>
        <a
          href={GALLERY_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-ghost inline-flex min-h-10 shrink-0 items-center justify-center gap-2 self-start px-3 py-2 text-sm"
        >
          打开参考网站
          <ExternalLink size={14} aria-hidden="true" />
          <span className="sr-only">（新标签页）</span>
        </a>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-[var(--theme-text-muted)]">在新标签页浏览并复制提示词，回到工作台粘贴使用。</p>
    </section>
  );
}
