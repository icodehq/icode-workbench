import { useState, type ReactNode } from 'react'
import { Badge, Button } from '@shared/ui'
import type { Host } from '@shared/client/types/host'
import type { Repo } from '@shared/client/types/repo'
import type { Session } from '@shared/client/types/session'
import type { Worktree } from '@shared/client/types/worktree'
import { TitleBar } from './TitleBar'

const host: Host = {
  id: 'host_dev',
  name: 'dev-wsl',
  online: true,
  platform: 'linux',
  arch: 'amd64',
  version: '0.46.0',
  revoked: false,
  lastSeenAt: null,
}

const repo: Repo = {
  id: 'repo_icode',
  path: '/home/olive/icode',
  name: 'icode',
  defaultBranch: 'master',
  available: true,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-09T00:00:00Z',
}

const worktree: Worktree = {
  id: 'wt_mobile',
  repoId: repo.id,
  kind: 'managed',
  path: '/home/olive/icode-wt/mobile-shell',
  branch: 'icode/mobile-shell',
  baseRef: 'master',
  baseOid: '50acdc2',
  state: 'ready',
  locked: false,
  createdAt: '2026-12-08T00:00:00Z',
  updatedAt: '2026-12-09T00:00:00Z',
}

const sessions: Session[] = [
  {
    id: 'ses_claude',
    worktreeId: worktree.id,
    title: 'Claude Code · iCode',
    harness: 'claude',
    providerId: 'anthropic',
    state: 'live',
    exitCode: null,
    exitRequested: false,
    error: null,
    resumeAvailable: true,
    createdAt: '2026-12-09T00:00:00Z',
    updatedAt: '2026-12-09T00:00:00Z',
  },
  {
    id: 'ses_codex',
    worktreeId: worktree.id,
    title: 'Codex · review pass',
    harness: 'codex',
    providerId: 'openai',
    state: 'live',
    exitCode: null,
    exitRequested: false,
    error: null,
    resumeAvailable: true,
    createdAt: '2026-12-09T00:00:00Z',
    updatedAt: '2026-12-09T00:00:00Z',
  },
  {
    id: 'ses_docs',
    worktreeId: 'wt_primary',
    title: 'Claude Code · docs',
    harness: 'claude',
    providerId: 'anthropic',
    state: 'exited',
    exitCode: 0,
    exitRequested: false,
    error: null,
    resumeAvailable: true,
    createdAt: '2026-12-09T00:00:00Z',
    updatedAt: '2026-12-09T00:00:00Z',
  },
]

function HarnessTile({ harness, size = 32 }: { harness: string; size?: number }) {
  const claude = harness === 'claude'
  return (
    <span
      className="grid shrink-0 place-items-center rounded-[9px] text-[13px] font-semibold text-white"
      style={{
        width: size,
        height: size,
        background: claude ? '#d97757' : '#7a9dff',
      }}
      aria-hidden="true"
    >
      {claude ? 'C' : 'X'}
    </span>
  )
}

function Rail({
  activeId,
  select,
}: {
  activeId: string
  select: (id: string) => void
}) {
  return (
    <aside className="flex min-h-0 flex-col border-r border-line bg-panel">

      <div className="mx-2 mb-2 flex h-8 shrink-0 items-center gap-2 rounded-md border border-line px-2.5 text-[12px] text-muted">
        <span aria-hidden="true">⌕</span>
        <span className="grow truncate">Search or run a command</span>
        <kbd className="text-[10px] text-faint">⌘K</kbd>
      </div>

      <div className="flex items-center justify-between px-3 pb-1 pt-2 text-[11px] font-medium text-faint">
        <span>Projects</span>
        <span>3</span>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-1.5 pb-3">
        <div className="flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-ink">
          <span className="text-faint" aria-hidden="true">▾</span>
          <span className="grid h-3.5 w-3.5 place-items-center rounded-[3px] border border-line-strong text-[9px] text-muted" aria-hidden="true">▣</span>
          <span className="truncate">{repo.name}</span>
          <span className="ml-auto text-[11px] text-faint">3</span>
        </div>

        <div className="ml-3 border-l border-line pl-2">
          <div className="flex h-8 items-center gap-2 rounded-md bg-[var(--ic-selected)] px-2 text-[12.5px]">
            <span className="text-faint" aria-hidden="true">⑂</span>
            <span className="truncate">{worktree.branch}</span>
            <span className="ml-auto text-[11px] text-faint">2</span>
          </div>

          <div className="mt-0.5 space-y-0.5">
            {sessions.slice(0, 2).map((session) => {
              const active = session.id === activeId
              return (
                <button
                  key={session.id}
                  type="button"
                  onClick={() => select(session.id)}
                  className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left ${
                    active ? 'bg-[var(--ic-selected)]' : 'hover:bg-[var(--ic-hover)]'
                  }`}
                  aria-current={active ? 'true' : undefined}
                >
                  <HarnessTile harness={session.harness} size={28} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px]">{session.title}</span>
                    <span className="block truncate text-[10.5px] text-muted">
                      {session.state === 'live' ? 'Running' : 'Idle'} · {worktree.branch}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>

          <div className="mt-1 flex h-8 items-center gap-2 rounded-md px-2 text-[12.5px] text-muted">
            <span className="text-faint" aria-hidden="true">⑂</span>
            <span className="truncate">Primary · {repo.defaultBranch}</span>
            <span className="ml-auto text-[11px] text-faint">1</span>
          </div>
          <button
            type="button"
            onClick={() => select('ses_docs')}
            className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left ${
              activeId === 'ses_docs' ? 'bg-[var(--ic-selected)]' : 'hover:bg-[var(--ic-hover)]'
            }`}
          >
            <HarnessTile harness="claude" size={28} />
            <span className="min-w-0">
              <span className="block truncate text-[12.5px]">Claude Code · docs</span>
              <span className="block text-[10.5px] text-muted">Idle</span>
            </span>
          </button>
        </div>

        {['aegis-command', 'stock_qualification', 'tianye_project'].map((name) => (
          <div key={name} className="flex h-8 items-center gap-2 rounded-md px-2 text-[12.5px] text-muted">
            <span className="text-faint" aria-hidden="true">›</span>
            <span className="grid h-3.5 w-3.5 place-items-center rounded-[3px] border border-line text-[9px]" aria-hidden="true">▣</span>
            <span className="truncate">{name}</span>
          </div>
        ))}
      </div>

      <div className="flex h-12 shrink-0 items-center gap-2 border-t border-line px-3 text-[11px] text-muted">
        <span className="h-1.5 w-1.5 rounded-full bg-brand" aria-hidden="true" />
        <span>Local · {host.name}</span>
        <span className="ml-auto text-faint">24/45</span>
      </div>
    </aside>
  )
}

function ToolCard({
  title,
  detail,
  meta,
  children,
}: {
  title: string
  detail: string
  meta: string
  children?: ReactNode
}) {
  return (
    <div className="rounded-[10px] border border-line bg-panel-raised">
      <div className="flex items-center gap-2 px-3 py-2 text-[12.5px]">
        <span className="grid h-5 w-5 place-items-center rounded-[5px] bg-[var(--ic-accent-soft)] text-[11px] text-accent" aria-hidden="true">◆</span>
        <span className="font-medium">{title}</span>
        <span className="truncate text-muted">{detail}</span>
        <span className="ml-auto rounded-full bg-[var(--ic-surface)] px-2 py-0.5 text-[10px] text-muted">{meta}</span>
      </div>
      {children ? <div className="border-t border-line px-3 py-2.5 text-[11.5px] text-muted">{children}</div> : null}
    </div>
  )
}

function Conversation({ session }: { session: Session }) {
  return (
    <div className="mx-auto flex w-full max-w-[900px] flex-col gap-5 px-8 py-7">
      <div className="ml-auto max-w-[560px] rounded-[18px] rounded-br-[6px] bg-[var(--ic-self-bg)] px-4 py-3 text-[14px] leading-6 text-[var(--ic-self-fg)]">
        Fix the flaky session attach when a worktree is restored.
      </div>

      <div className="flex items-start gap-3">
        <HarnessTile harness={session.harness} size={30} />
        <div className="min-w-0 flex-1">
          <div className="mb-2 flex items-baseline gap-2">
            <span className="text-[13px] font-medium">{session.title.split(' · ')[0]}</span>
            <span className="text-[11px] text-faint">2m</span>
          </div>
          <p className="max-w-[760px] text-[14px] leading-7 text-ink">
            Found the race. <code className="rounded bg-[var(--ic-surface)] px-1 py-0.5 font-mono text-[12px]">attach()</code> leases
            the terminal before the worktree is ready, so a stale incarnation can win. I guarded the live path and made the
            starting path wait for the new incarnation.
          </p>

          <div className="mt-4 space-y-2">
            <ToolCard title="Read" detail="server/session/service.ts" meta="118 lines" />
            <ToolCard title="Grep" detail={'"attach" in server/session'} meta="14 matches" />
            <ToolCard title="Edit" detail="server/session/service.ts" meta="+9 −3">
              <div className="rounded-md bg-[var(--ic-term-bg)] px-3 py-2 font-mono text-[11px] leading-5 text-[var(--ic-term-text)]">
                <div><span className="text-[var(--ic-term-muted)]">42</span>  if (session.state === 'live') {'{'}</div>
                <div className="bg-[var(--ic-add)]"><span className="text-[var(--ic-term-muted)]">42+</span> if (session.state === 'live' &amp;&amp; session.incarnationId) {'{'}</div>
                <div className="bg-[var(--ic-del)]"><span className="text-[var(--ic-term-muted)]">43−</span>   await terminal.attach(session)</div>
                <div><span className="text-[var(--ic-term-muted)]">45</span> {'}'} else if (session.state === 'starting') {'{'}</div>
                <div><span className="text-[var(--ic-term-muted)]">46</span>   await terminal.waitForIncarnation(session.id)</div>
                <div><span className="text-[var(--ic-term-muted)]">47</span> {'}'}</div>
              </div>
            </ToolCard>
            <ToolCard title="Run" detail="go test ./server/internal/session/..." meta="14 passed · 2.1s" />
          </div>

          <p className="mt-4 max-w-[760px] text-[14px] leading-7 text-ink">
            Two files changed, +18 −4. The review is on the right — tell me if you want the timeout tightened before we commit.
          </p>

          <div className="mt-4 rounded-[10px] border border-[var(--ic-orange)] bg-[var(--ic-orange-soft)] p-3">
            <div className="mb-2 flex items-center gap-2 text-[12px] font-medium text-[var(--ic-orange)]">
              <span aria-hidden="true">◔</span> Approval needed
              <span className="font-normal text-muted">Run a command</span>
            </div>
            <div className="rounded-md border border-line bg-panel px-3 py-2 font-mono text-[11.5px] text-ink">
              git commit -am &quot;Fix session attach race on restore&quot;
            </div>
            <div className="mt-3 flex gap-2">
              <Button variant="primary" size="sm">Approve</Button>
              <Button variant="ghost" size="sm">Deny</Button>
            </div>
          </div>

          <div className="mt-5 flex items-center gap-2 text-[11.5px] text-accent">
            <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
            Waiting for your review
          </div>
        </div>
      </div>
    </div>
  )
}

function TerminalView() {
  return (
    <div className="mx-8 my-6 rounded-[10px] border border-[var(--ic-term-line)] bg-[var(--ic-term-bg)] p-4 font-mono text-[12px] leading-6 text-[var(--ic-term-text)]">
      <div><span className="text-[var(--ic-term-muted)]">~/icode/wt/mobile-shell</span> $ git status --short</div>
      <div> M server/session/service.ts</div>
      <div> M web/mobile/session.tsx</div>
      <div className="mt-2"><span className="text-[var(--ic-term-muted)]">~/icode/wt/mobile-shell</span> $ go test ./server/internal/session/...</div>
      <div className="text-accent">ok  icode/server/internal/session  2.1s</div>
      <div className="mt-2"><span className="text-[var(--ic-term-muted)]">~/icode/wt/mobile-shell</span> $ <span className="inline-block h-4 w-2 translate-y-0.5 bg-accent" aria-hidden="true" /></div>
    </div>
  )
}

function SessionPane({ session }: { session: Session }) {
  const [tab, setTab] = useState<'conversation' | 'terminal'>('conversation')
  return (
    <main className="min-h-0 p-2">
      <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-[14px] border border-line bg-panel" style={{ boxShadow: 'var(--ic-shadow-sheet)' }}>
        <header className="flex h-16 shrink-0 items-center gap-3 border-b border-line px-4">
          <HarnessTile harness={session.harness} size={36} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em]">{session.title}</h1>
              <Badge status="success" text={session.state === 'live' ? 'Running' : 'Idle'} />
            </div>
            <div className="truncate text-[11.5px] text-muted">{repo.name} / {worktree.branch}</div>
          </div>
          <div className="ml-auto flex items-center gap-1 rounded-md border border-line bg-panel-raised p-0.5">
            {(['conversation', 'terminal'] as const).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setTab(value)}
                className={`rounded-[5px] px-2.5 py-1 text-[11.5px] capitalize ${
                  tab === value ? 'bg-panel text-ink shadow-sm' : 'text-muted hover:text-ink'
                }`}
                aria-pressed={tab === value}
              >
                {value}
              </button>
            ))}
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto">
          {tab === 'conversation' ? <Conversation session={session} /> : <TerminalView />}
        </div>

        {tab === 'conversation' ? (
          <div className="shrink-0 border-t border-line p-3">
            <div className="mx-auto flex max-w-[900px] items-end gap-2 rounded-[12px] border border-line bg-panel-raised px-3 py-2">
              <span className="pb-1 text-[16px] text-muted" aria-hidden="true">+</span>
              <textarea
                rows={1}
                placeholder="Send a message…"
                className="max-h-24 min-h-6 flex-1 resize-none bg-transparent py-1 text-[13px] text-ink outline-none placeholder:text-faint"
              />
              <span className="hidden items-center gap-1 pb-1 text-[11px] text-muted sm:flex">
                <HarnessTile harness={session.harness} size={16} />
                {session.harness === 'claude' ? 'Claude · Sonnet' : 'Codex · GPT-5'}
              </span>
              <span className="grid h-7 w-7 place-items-center rounded-full bg-accent text-[13px] text-accent-ink" aria-hidden="true">↑</span>
            </div>
          </div>
        ) : null}
      </div>
    </main>
  )
}

const changedFiles = [
  { path: 'server/session/service.ts', add: 12, del: 3 },
  { path: 'web/mobile/session.tsx', add: 6, del: 1 },
]

function ReviewPane() {
  const [tab, setTab] = useState<'changes' | 'files' | 'history'>('changes')
  return (
    <aside className="min-h-0 border-l border-line bg-panel p-2">
      <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-[14px] border border-line bg-panel-raised" style={{ boxShadow: 'var(--ic-shadow-sheet)' }}>
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
          <span className="text-[13px] font-medium">Review</span>
          <span className="text-[11px] text-faint">2 files</span>
          <Button variant="primary" size="sm" className="ml-auto">Commit</Button>
        </header>

        <div className="flex shrink-0 gap-1 border-b border-line px-2 py-1.5">
          {(['changes', 'files', 'history'] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setTab(value)}
              className={`rounded-[5px] px-2 py-1 text-[11.5px] capitalize ${
                tab === value ? 'bg-panel text-ink' : 'text-muted hover:text-ink'
              }`}
              aria-pressed={tab === value}
            >
              {value}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-2">
          {changedFiles.map((file) => (
            <div key={file.path} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[11.5px] hover:bg-panel">
              <span className="text-faint" aria-hidden="true">▤</span>
              <span className="truncate">{file.path}</span>
              <span className="ml-auto text-accent">+{file.add}</span>
              <span className="text-[var(--ic-red)]">−{file.del}</span>
            </div>
          ))}

          <div className="mt-2 overflow-hidden rounded-md border border-line">
            <div className="border-b border-line bg-[var(--ic-surface)] px-2 py-1 text-[10.5px] text-muted">
              server/session/service.ts · @@ −41,7 +41,9 @@
            </div>
            <div className="font-mono text-[10.5px] leading-5">
              {[
                ['41', '41', 'const session = await store.get(id)', ''],
                ['42', '42', 'if (session.state === \'live\') {', 'del'],
                ['', '42', 'if (session.state === \'live\' && session.incarnationId) {', 'add'],
                ['43', '43', '  await terminal.attach(session)', 'del'],
                ['', '44', '}', 'add'],
                ['44', '', '} else if (session.state === \'starting\') {', ''],
                ['45', '45', '  await terminal.waitForIncarnation(session.id)', ''],
                ['46', '46', '}', ''],
              ].map(([oldNo, newNo, text, kind], index) => (
                <div
                  key={index}
                  className={`flex gap-2 px-2 ${
                    kind === 'add' ? 'bg-[var(--ic-add)]' : kind === 'del' ? 'bg-[var(--ic-del)]' : ''
                  }`}
                >
                  <span className="w-5 text-right text-faint">{oldNo}</span>
                  <span className="w-5 text-right text-faint">{newNo}</span>
                  <span className="min-w-0 flex-1 whitespace-pre text-ink">{text}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <footer className="flex shrink-0 items-center gap-2 border-t border-line p-2">
          <input
            className="h-8 min-w-0 flex-1 rounded-md border border-line bg-panel px-2 text-[11.5px] text-ink outline-none placeholder:text-faint focus:border-accent"
            placeholder="Commit message"
            defaultValue="Fix session attach race on restore"
          />
          <Button variant="primary" size="sm">Commit 2 files</Button>
        </footer>
      </div>
    </aside>
  )
}

export function App() {
  const [activeId, setActiveId] = useState(sessions[0]?.id ?? '')
  const activeSession = sessions.find((session) => session.id === activeId) ?? sessions[0]
  if (!activeSession) return null

  return (
    <div className="flex h-full flex-col overflow-hidden bg-canvas text-ink">
      <TitleBar
        action={
          <a href="?" className="rounded-md px-2 py-1 text-[10.5px] text-faint hover:bg-panel-raised hover:text-muted">
            Live data
          </a>
        }
      />
      <div className="grid min-h-0 flex-1 grid-cols-[280px_minmax(0,1fr)_320px] overflow-hidden">
        <Rail activeId={activeId} select={setActiveId} />
        <SessionPane session={activeSession} />
        <ReviewPane />
      </div>
    </div>
  )
}
