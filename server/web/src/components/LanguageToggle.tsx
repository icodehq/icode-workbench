import { toggleLocale, useLocale } from '../i18n'

/**
 * One-tap language switch. Shows the language you would switch to, which is
 * the convention people expect from bilingual products.
 */
export function LanguageToggle({ className = '' }: { className?: string }) {
  const locale = useLocale()
  const next = locale === 'zh-CN' ? 'English' : '中文'
  return (
    <button
      type="button"
      aria-label={`Language: ${next}`}
      title={`Switch to ${next}`}
      onClick={toggleLocale}
      className={`inline-flex h-7 items-center rounded px-2 text-[11px] font-medium text-muted transition-colors hover:bg-panel-raised hover:text-ink focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent active:scale-95 motion-reduce:active:scale-100 ${className}`}
    >
      {next}
    </button>
  )
}
