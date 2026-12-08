import { useEffect, useState } from 'react'
import { useAuth } from '../state/AuthProvider'
import { Alert, Button, Dialog } from '../components/ui'
import { LanguageToggle } from '../components/LanguageToggle'
import { PlusIcon, RefreshIcon, SessionIcon } from '../components/workbench/icons'
import { relativeAge } from '../components/workbench/attention'
import { sessionPrimaryLabel } from '../components/workbench/tree-model'
import { useT } from '../i18n'
import { withShell } from '../shell'
import type { Host } from '@shared/client/types/host'
import type { Session } from '@shared/client/types/session'
import type { MobileFleet } from './use-mobile-fleet'
import { MobileNewSession } from './MobileNewSession'
import { sessionSummary, type SessionSummary, type SessionTone } from './session-summary'

type Filter = 'all' | 'needs' | 'running'

interface MobileHomeProps {
  fleet: MobileFleet
  onOpen: (host: Host, session: Session) => void
}

const TONE_DOT: Record<SessionTone, string> = {
  accent: 'bg-accent ring-2 ring-accent/20',
  warning: 'bg-warning',
  danger: 'bg-danger',
  success: 'bg-success',
  muted: 'bg-muted',
}

function initialsOf(name: string, username: string): string {
  const source = name.trim() || username.trim()
  if (source === '') return '?'
  const words = source.split(/\s+/).filter(Boolean)
  if (words.length >= 2) return (words[0]![0]! + words[1]![0]!).toUpperCase()
  return source.slice(0, 2).toUpperCase()
}

export function MobileHome({ fleet, onOpen }: MobileHomeProps) {
  const t = useT()
  const { state, logout } = useAuth()
  const [filter, setFilter] = useState<Filter>('all')
  const [accountOpen, setAccountOpen] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const [tick, setTick] = useState(0)
  const user = state.phase === 'ready' ? state.user : null

  // Ages and "waiting for 4m" labels stay honest while the list sits open.
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  void tick

  const groups = fleet.hosts
    .filter((host) => host.online)
    .map((host) => {
      const sessions = (fleet.sessionsByHost[host.id] ?? [])
        .map((session) => ({ session, summary: sessionSummary(session) }))
        .sort((left, right) => {
          if (left.summary.attention !== right.summary.attention) {
            return left.summary.attention ? -1 : 1
          }
          if (left.summary.running !== right.summary.running) {
            return left.summary.running ? -1 : 1
          }
          return Date.parse(right.session.updatedAt) - Date.parse(left.session.updatedAt)
        })
      return { host, sessions }
    })
    .filter((group) => group.sessions.length > 0)

  const allRows = groups.flatMap((group) => group.sessions)
  const totalSessions = allRows.length
  const attentionCount = fleet.attention.length
  const runningCount = allRows.filter(
    (row) => row.summary.running && !row.summary.attention,
  ).length
  const offlineHosts = fleet.hosts.filter((host) => !host.online).length
  const onlineHosts = fleet.hosts.filter((host) => host.online).length

  function matches(summary: SessionSummary): boolean {
    if (filter === 'needs') return summary.attention
    if (filter === 'running') return summary.running && !summary.attention
    return true
  }

  const visibleGroups = groups
    .map((group) => ({
      host: group.host,
      sessions: group.sessions.filter((row) => matches(row.summary)),
    }))
    .filter((group) => group.sessions.length > 0)

  const visibleAttention = filter === 'running' ? [] : fleet.attention
  const filterEmpty = totalSessions > 0 && visibleGroups.length === 0
    && visibleAttention.length === 0

  const summaryLine = fleet.loading && totalSessions === 0
    ? t('Loading…')
    : [
        attentionCount > 0 ? t('{n} need you', { n: attentionCount }) : '',
        runningCount > 0 ? t('{n} running', { n: runningCount }) : '',
      ].filter(Boolean).join(' · ') || t('No sessions need you.')

  const chips: Array<{ key: Filter; label: string; count: number }> = [
    { key: 'all', label: t('All'), count: totalSessions },
    { key: 'needs', label: t('Needs you'), count: attentionCount },
    { key: 'running', label: t('Running'), count: runningCount },
  ]

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas text-ink">
      <header className="flex h-14 shrink-0 items-center gap-2 px-4">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand/15 text-brand">
          <SessionIcon className="h-4 w-4" />
        </span>
        <span className="text-[16px] font-semibold tracking-[-0.015em]">
          <span className="text-brand">i</span>Code
        </span>
        <span className="flex-1" />
        <button
          type="button"
          aria-label={t('New session')}
          title={t('New session')}
          disabled={onlineHosts === 0}
          onClick={() => setNewOpen(true)}
          className="flex h-11 w-11 items-center justify-center rounded-xl transition-transform duration-100 active:scale-[0.93] active:bg-panel-raised motion-reduce:transition-none disabled:opacity-40"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-accent text-accent-ink">
            <PlusIcon className="h-4 w-4" />
          </span>
        </button>
        <button
          type="button"
          aria-label={t('Refresh sessions')}
          title={t('Refresh')}
          disabled={fleet.loading || fleet.refreshing}
          onClick={() => void fleet.refresh()}
          className="flex h-11 w-11 items-center justify-center rounded-xl text-muted transition-colors active:bg-panel-raised disabled:opacity-50"
        >
          <span className={fleet.refreshing ? 'animate-spin motion-reduce:animate-none' : undefined}>
            <RefreshIcon className="h-4 w-4" />
          </span>
        </button>
        {user !== null ? (
          <button
            type="button"
            aria-label={t('Account')}
            onClick={() => setAccountOpen(true)}
            className="flex h-11 w-11 items-center justify-center rounded-xl active:bg-panel-raised"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-panel-raised text-[11px] font-semibold text-ink">
              {initialsOf(user.name, user.username)}
            </span>
          </button>
        ) : null}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="px-4 pb-[calc(2.5rem+env(safe-area-inset-bottom))] pt-2">
          <h1 className="text-[27px] font-semibold leading-tight tracking-[-0.02em]">
            {t('Sessions')}
          </h1>
          <p className="mt-1.5 text-[12.5px] text-muted">{summaryLine}</p>

          <div className="mt-3.5 flex gap-2 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {chips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                aria-pressed={filter === chip.key}
                onClick={() => setFilter(chip.key)}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors ${
                  filter === chip.key
                    ? 'border-accent/45 bg-accent/15 text-ink'
                    : 'border-line bg-panel text-muted active:bg-panel-raised'
                }`}
              >
                {chip.label}
                <span className={`text-[10px] font-semibold ${
                  chip.key === 'needs' && chip.count > 0 ? 'text-warning' : 'text-muted'
                }`}>
                  {chip.count}
                </span>
              </button>
            ))}
          </div>

          {fleet.error !== null ? (
            <div className="mt-4">
              <Alert
                type="error"
                showIcon
                message={fleet.error}
                action={(
                  <Button size="small" type="text" onClick={() => void fleet.refresh()}>
                    {t('Retry')}
                  </Button>
                )}
              />
            </div>
          ) : null}

          {visibleAttention.length > 0 ? (
            <section aria-label={t('Needs attention')} className="mt-5">
              <div className="flex items-center gap-2 px-1">
                <h2 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                  {t('Needs attention')}
                </h2>
                <span className="min-w-[18px] rounded-full border border-line bg-panel-raised px-1.5 text-center text-[10px] font-medium tabular-nums text-ink">
                  {attentionCount}
                </span>
              </div>
              <div className="mt-2 space-y-2">
                {visibleAttention.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => onOpen(item.host, item.session)}
                    className="flex w-full flex-col rounded-2xl border border-line bg-panel p-3 text-left transition-colors active:bg-panel-raised"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          item.tone === 'danger' ? 'bg-danger' : item.tone === 'warning' ? 'bg-warning' : 'bg-success'
                        }`}
                      />
                      <span className="min-w-0 flex-1 truncate text-[14.5px] font-medium">
                        {sessionPrimaryLabel(item.session)}
                      </span>
                      <span className="shrink-0 text-[11px] tabular-nums text-muted">
                        {relativeAge(item.at)}
                      </span>
                      <span aria-hidden="true" className="shrink-0 text-[17px] leading-none text-muted">›</span>
                    </span>
                    <span className={`mt-1 pl-4 text-[12px] font-medium ${
                      item.tone === 'danger' ? 'text-danger' : item.tone === 'warning' ? 'text-warning' : 'text-success'
                    }`}>
                      {item.label}
                    </span>
                    <span className="mt-0.5 truncate pl-4 text-[11.5px] text-muted">{item.host.name}</span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          {fleet.loading && totalSessions === 0 ? (
            <div className="mt-5 space-y-2" aria-label={t('Loading…')}>
              {[0, 1, 2].map((row) => (
                <div key={row} className="h-14 animate-pulse rounded-2xl bg-panel-raised/60 motion-reduce:animate-none" />
              ))}
            </div>
          ) : totalSessions === 0 ? (
            <div className="mt-8 rounded-2xl border border-dashed border-line px-5 py-8 text-center">
              <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-panel-raised text-muted">
                <SessionIcon className="h-5 w-5" />
              </span>
              {fleet.hosts.length === 0 ? (
                <>
                  <p className="mt-3 text-[13px] font-medium text-ink">{t('No hosts enrolled')}</p>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                    {t('Enroll an icodelet host to start.')}
                  </p>
                </>
              ) : offlineHosts === fleet.hosts.length ? (
                <>
                  <p className="mt-3 text-[13px] font-medium text-ink">{t('All hosts are offline.')}</p>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                    {t('Reconnect a host to see its sessions.')}
                  </p>
                </>
              ) : (
                <>
                  <p className="mt-3 text-[13px] font-medium text-ink">{t('No sessions yet')}</p>
                  <p className="mt-1 text-[11.5px] leading-relaxed text-muted">
                    {t('Sessions started on your hosts will show up here.')}
                  </p>
                </>
              )}
              {onlineHosts > 0 ? (
                <button
                  type="button"
                  onClick={() => setNewOpen(true)}
                  className="mt-4 inline-flex h-10 items-center gap-1.5 rounded-xl bg-accent px-4 text-[13px] font-semibold text-accent-ink transition-transform active:scale-[0.99]"
                >
                  <PlusIcon className="h-3.5 w-3.5" />
                  {t('New session')}
                </button>
              ) : null}
            </div>
          ) : (
            <>
              {visibleGroups.map((group) => (
                <section key={group.host.id} aria-label={group.host.name} className="mt-6">
                  <div className="flex items-center gap-2 px-1">
                    <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-success" />
                    <h2 className="min-w-0 flex-1 truncate text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                      {group.host.name}
                    </h2>
                    <span className="text-[10px] tabular-nums text-muted">{group.sessions.length}</span>
                  </div>
                  <div className="mt-2 overflow-hidden rounded-2xl border border-line bg-panel">
                    {group.sessions.map(({ session, summary }) => (
                      <button
                        key={session.id}
                        type="button"
                        onClick={() => onOpen(group.host, session)}
                        className="flex min-h-14 w-full items-center gap-3 border-t border-line px-3.5 py-2.5 text-left transition-colors first:border-t-0 active:bg-panel-raised"
                      >
                        <span
                          aria-hidden="true"
                          className={`h-2 w-2 shrink-0 rounded-full ${TONE_DOT[summary.tone]}`}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] text-ink">{summary.title}</span>
                          <span className="mt-0.5 block truncate text-[11.5px] text-muted">
                            {summary.detail}{summary.age !== '' ? ` · ${summary.age}` : ''}
                          </span>
                        </span>
                        <span aria-hidden="true" className="shrink-0 text-[18px] leading-none text-muted">›</span>
                      </button>
                    ))}
                  </div>
                </section>
              ))}

              {filterEmpty ? (
                <p className="mt-6 text-center text-[11.5px] text-muted">
                  {t('Nothing here right now.')}
                </p>
              ) : null}
            </>
          )}

          {offlineHosts > 0 && totalSessions > 0 ? (
            <p className="mt-6 text-center text-[11px] text-muted">
              {t('Offline hosts')}: {offlineHosts}
            </p>
          ) : null}
        </div>
      </div>

      <MobileNewSession
        open={newOpen}
        hosts={fleet.hosts}
        onClose={() => setNewOpen(false)}
        onCreated={(host, session) => {
          fleet.patchSession(host.id, session)
          onOpen(host, session)
        }}
      />

      <Dialog
        open={accountOpen}
        onClose={() => setAccountOpen(false)}
        title={t('Account')}
        footer={(
          <>
            <Button type="text" onClick={() => setAccountOpen(false)}>{t('Cancel')}</Button>
            <Button
              type="text"
              danger
              onClick={() => {
                setAccountOpen(false)
                void logout()
              }}
            >
              {t('Sign out')}
            </Button>
          </>
        )}
      >
        <div className="space-y-4">
          <div>
            <p className="text-sm text-ink">{user?.name ?? ''}</p>
            <p className="text-xs text-muted">{user?.username ?? ''}</p>
          </div>
          <div className="flex items-center justify-between rounded-md border border-line px-3 py-2">
            <span className="text-xs text-muted">{t('Language')}</span>
            <LanguageToggle />
          </div>
          <a
            href={withShell(window.location.href, 'desktop')}
            className="flex min-h-11 items-center justify-center rounded-md border border-line text-[12px] font-medium text-muted active:bg-panel-raised"
          >
            {t('Use desktop site')}
          </a>
        </div>
      </Dialog>
    </div>
  )
}
