import { AdePreview } from './AdePreview'

export function AdeIntro({ className = '', showPreview = true }: { className?: string; showPreview?: boolean }) {
  return (
    <div className={className}>
      <p className="font-mono text-[9px] uppercase tracking-[0.14em] text-muted">Agent Development Environment</p>
      <h1 className="mt-3 max-w-[520px] text-balance text-[28px] font-semibold leading-[1.12] tracking-[-0.035em] text-ink lg:text-[40px]">
        The ADE for
        <br />
        coding agents
      </h1>
      <p className="mt-4 max-w-[470px] text-pretty text-[12px] leading-[1.65] text-muted">
        iCode is an ADE: connect hosts, manage repos, worktrees, and sessions, and run, watch, and review coding agents in a
        real terminal.
      </p>
      {showPreview ? <AdePreview /> : null}
    </div>
  )
}
