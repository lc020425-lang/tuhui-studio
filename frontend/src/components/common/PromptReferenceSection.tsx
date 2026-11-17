import { BookOpen, ExternalLink } from 'lucide-react';

const GALLERY_URL = 'https://prompt.qqsrc.com/gallery?cat=%E4%BA%A7%E5%93%81%E7%94%B5%E5%95%86';

export function PromptReferenceSection({ className = '', headingLevel = 3 }: { className?: string; headingLevel?: 2 | 3 }) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  return (
    <section aria-label="外部提示词参考" className={className}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)]">
            <BookOpen size={15} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <Heading className="text-sm font-semibold text-[var(--fg)]">产品电商提示词参考</Heading>
            <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">水仙的 AI 提示词 · 产品电商分类</p>
          </div>
        </div>
        <a
          href={GALLERY_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-ghost inline-flex h-8 shrink-0 items-center justify-center gap-1.5 self-start rounded-full px-3.5 text-xs font-medium"
        >
          打开参考网站
          <ExternalLink size={12} aria-hidden="true" />
          <span className="sr-only">（新标签页）</span>
        </a>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-[var(--fg-muted)]">
        在新标签页浏览并复制提示词，回到工作台粘贴使用；如需批量同步外部源，可在右侧及下方来源列表中维护 JSON 地址。
      </p>
    </section>
  );
}
