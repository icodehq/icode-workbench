import type { ReactNode } from 'react'
import { AdeIntro } from './AdeIntro'
import { Brand } from '../Brand'
import { LanguageToggle } from '../LanguageToggle'
import { useT } from '../../i18n'

interface AuthLayoutProps {
  title: string
  subtitle: string
  children: ReactNode
}

export function AuthLayout({ title, subtitle, children }: AuthLayoutProps) {
  const t = useT()
  return (
    <main className="auth-canvas relative isolate grid min-h-screen overflow-hidden text-ink lg:grid-cols-[minmax(0,1.15fr)_minmax(430px,0.85fr)]">
      <div className="absolute right-4 top-4 z-20">
        <LanguageToggle />
      </div>
      <section className="relative z-10 hidden min-h-screen flex-col px-14 py-10 lg:flex">
        <Brand />
        <AdeIntro className="auth-enter my-auto py-10" />
      </section>

      <section className="auth-panel relative z-10 flex min-h-screen items-start justify-center border-line px-5 py-7 sm:px-6 lg:items-center lg:border-l lg:px-14 lg:py-10">
        <div className="auth-enter auth-enter-delayed w-full max-w-[420px]">
          <Brand className="mb-8 lg:hidden" />
          <AdeIntro showPreview={false} className="mb-8 lg:hidden" />

          <header className="space-y-1.5">
            <h1 className="text-balance text-[24px] font-semibold leading-tight tracking-[-0.025em] text-ink">{title}</h1>
            <p className="text-pretty text-[12px] leading-relaxed text-muted">{subtitle}</p>
          </header>

          <div className="mt-7">{children}</div>

          <div className="mt-7 flex items-center gap-1.5 text-[9px] text-muted">
            <span>iCode Workbench</span>
            <span>·</span>
            <span>{t('Shared workspace')}</span>
          </div>
        </div>
      </section>
    </main>
  )
}
