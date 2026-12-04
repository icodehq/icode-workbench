import type { ReactNode } from 'react'
import { translate as tr } from '../../i18n'

type GlyphName = 'chevron-down' | 'chevron-right' | 'server' | 'folder-git' | 'branch'

const glyphs: Record<GlyphName, ReactNode> = {
  'chevron-down': <path d="m6 9 6 6 6-6" />,
  'chevron-right': <path d="m9 6 6 6-6 6" />,
  server: (
    <>
      <rect x="4" y="4" width="16" height="6" rx="1.5" />
      <rect x="4" y="14" width="16" height="6" rx="1.5" />
      <path d="M8 7h.01M8 17h.01" />
    </>
  ),
  'folder-git': (
    <>
      <path d="M3.5 6.5h6l2 2h9v9.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
      <circle cx="12" cy="14" r="1.4" />
      <path d="M12 10v2.6" />
    </>
  ),
  branch: (
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="7" r="2" />
      <path d="M6 7v10M8 7h2a4 4 0 0 1 4 4v0a4 4 0 0 0 4 4" />
    </>
  ),
}

function Glyph({ name }: { name: GlyphName }) {
  return (
    <svg
      className="h-[10px] w-[10px] shrink-0 text-muted"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {glyphs[name]}
    </svg>
  )
}

function PreviewRow({
  depth = 0,
  active = false,
  glyph,
  label,
  meta,
  live = false,
  offline = false,
}: {
  depth?: 0 | 1 | 2 | 3
  active?: boolean
  glyph: GlyphName
  label: string
  meta?: string
  live?: boolean
  offline?: boolean
}) {
  const indentation = ['px-1', 'pl-3.5', 'pl-7', 'pl-10'][depth]
  return (
    <div className={`flex h-[19px] min-w-0 items-center gap-1 rounded-[3px] ${indentation} ${active ? 'bg-panel-raised' : ''}`}>
      <Glyph name={glyph} />
      <span className="min-w-0 truncate text-[9px] text-ink">{label}</span>
      {meta ? <span className="ml-auto text-[8px] text-muted">{meta}</span> : null}
      {live || offline ? (
        <span className={`h-[5px] w-[5px] shrink-0 rounded-full ${live ? 'bg-brand' : 'bg-line-strong'}`} />
      ) : null}
    </div>
  )
}

export function AdePreview() {
  return (
    <div className="auth-preview mt-8 w-full max-w-[520px] overflow-hidden rounded-lg border border-line" aria-hidden="true">
      <div className="flex h-[30px] items-center gap-2 border-b border-line px-2.5 text-[9px] text-muted">
        <span className="h-1.5 w-1.5 rounded-full bg-line-strong" />
        <span className="font-medium text-ink">iCode</span>
        <span>{tr('Shared workspace')}</span>
      </div>
      <div className="grid min-h-[176px] grid-cols-[192px_minmax(0,1fr)]">
        <div className="border-r border-line p-2">
          <div className="px-1 pb-1 text-[8px] font-semibold uppercase tracking-[0.12em] text-muted">{tr('Hosts')}</div>
          <PreviewRow glyph="chevron-down" label="dev-wsl" live />
          <PreviewRow depth={1} glyph="folder-git" label="atlas-console" meta="4" />
          <PreviewRow depth={2} active glyph="branch" label="feature/command-palette" meta="1" />
          <PreviewRow depth={3} glyph="branch" label="Polish command palette" live />
          <PreviewRow glyph="chevron-right" label="build-box" offline />
        </div>
        <div className="overflow-hidden bg-canvas p-3 font-mono text-[9px] leading-relaxed text-muted">
          <div><span className="text-brand">❯</span> <span className="text-ink">icode status</span></div>
          <div><span className="text-brand">dev-wsl</span> <span>online · 3 sessions</span></div>
          <div><span>build-box</span> <span>offline</span></div>
          <div><span className="text-brand">❯</span> <span className="inline-block h-2.5 w-[5px] bg-ink align-[-1px]" /></div>
        </div>
      </div>
    </div>
  )
}
