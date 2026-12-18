import { useRouter } from 'expo-router'
import {
  ChevronDown,
  ChevronRight,
  Folder,
  GitBranch,
  Plus,
  Search,
  X,
} from 'lucide-react-native'
import { useMemo, useState, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextStyle,
} from 'react-native'
import { HomeHeader } from '../../src/components/HomeHeader'
import { HarnessBadge } from '../../src/components/HarnessBadge'
import { Button, EmptyState, Pill, PressableScale, Screen, StatusDot } from '../../src/components/ui'
import { useInbox, type InboxHostEntry, type InboxHostWorktree } from '../../src/fleet/InboxProvider'
import { harnessLabel, platformLabel } from '../../src/fleet/display'
import { useHostCatalog } from '../../src/hosts/HostCatalogProvider'
import { useTheme } from '../../src/theme/ThemeProvider'
import { spacing, type ThemeColors } from '../../src/theme/tokens'
import type { SessionSummary } from '../../src/transport/tree'

const searchInputWebReset = Platform.OS === 'web'
  ? ({ outlineStyle: 'none' } as unknown as TextStyle)
  : undefined

interface WorktreeSummary {
  label: string
  tone: 'green' | 'orange' | 'red' | 'faint'
}

function worktreeSummary(sessions: SessionSummary[]): WorktreeSummary {
  const count = sessions.length
  if (count === 0) return { label: 'No sessions', tone: 'faint' }
  const waiting = sessions.find((session) => session.activity?.state === 'waiting')
  if (waiting !== undefined) {
    const kind = waiting.activity?.attentionKind
    const suffix = kind === 'permission' || kind === 'question' ? ' waiting on you' : ' waiting'
    return { label: `${count} session${count === 1 ? '' : 's'} · ${harnessLabel(waiting.harness)}${suffix}`, tone: 'orange' }
  }
  const failed = sessions.find((session) => session.state === 'failed')
  if (failed !== undefined) {
    return { label: `${count} session${count === 1 ? '' : 's'} · ${harnessLabel(failed.harness)} failed`, tone: 'red' }
  }
  const working = sessions.find((session) => session.activity?.state === 'working')
  if (working !== undefined) {
    return { label: `${count} session${count === 1 ? '' : 's'} · ${harnessLabel(working.harness)} working`, tone: 'green' }
  }
  const unread = sessions.find((session) => session.activity?.unread === true)
  if (unread !== undefined) {
    return { label: `${count} session${count === 1 ? '' : 's'} · ${harnessLabel(unread.harness)} finished`, tone: 'green' }
  }
  return { label: `${count} session${count === 1 ? '' : 's'}`, tone: 'faint' }
}

function toneColor(theme: ThemeColors, tone: WorktreeSummary['tone']): string {
  if (tone === 'green') return theme.green
  if (tone === 'orange') return theme.orange
  if (tone === 'red') return theme.red
  return theme.faint
}

function sessionPillTone(state: string): 'green' | 'orange' | 'red' | 'muted' {
  if (state === 'live') return 'green'
  if (state === 'failed') return 'red'
  if (state === 'starting') return 'orange'
  return 'muted'
}

export default function HostsScreen() {
  const theme = useTheme()
  const router = useRouter()
  const { hosts } = useHostCatalog()
  const { fleetHosts, hostStatus, loading, refreshing, refresh } = useInbox()
  const [query, setQuery] = useState('')
  const [collapsedHosts, setCollapsedHosts] = useState<ReadonlySet<string>>(() => new Set())
  const [collapsedRepos, setCollapsedRepos] = useState<ReadonlySet<string>>(() => new Set())
  const [expandedWorktrees, setExpandedWorktrees] = useState<ReadonlySet<string>>(() => new Set())

  const normalized = query.trim().toLowerCase()
  const searching = normalized !== ''

  const filtered = useMemo(() => {
    if (!searching) return fleetHosts
    const out: InboxHostEntry[] = []
    for (const entry of fleetHosts) {
      const hostHit = entry.host.name.toLowerCase().includes(normalized)
        || platformLabel(entry.host.platform).toLowerCase().includes(normalized)
      if (hostHit) {
        out.push(entry)
        continue
      }
      const repos = entry.repos.flatMap((repoNode) => {
        const repoHit = repoNode.repo.name.toLowerCase().includes(normalized)
          || repoNode.repo.path.toLowerCase().includes(normalized)
        if (repoHit) return [repoNode]
        const worktrees = repoNode.worktrees.filter((worktreeNode) => (
          worktreeNode.worktree.branch.toLowerCase().includes(normalized)
          || worktreeNode.worktree.path.toLowerCase().includes(normalized)
          || worktreeNode.sessions.some((session) => (
            (session.title || '').toLowerCase().includes(normalized)
            || harnessLabel(session.harness).toLowerCase().includes(normalized)
          ))
        ))
        return worktrees.length === 0 ? [] : [{ repo: repoNode.repo, worktrees }]
      })
      if (repos.length > 0) out.push({ ...entry, repos })
    }
    return out
  }, [fleetHosts, normalized, searching])

  function toggleHost(key: string): void {
    setCollapsedHosts((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function toggleRepo(key: string): void {
    setCollapsedRepos((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function toggleWorktree(key: string): void {
    setExpandedWorktrees((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function openSession(entry: InboxHostEntry, session: SessionSummary): void {
    router.push({
      pathname: '/session/[instanceId]/[hostId]/[sessionId]',
      params: { instanceId: entry.instanceId, hostId: entry.host.id, sessionId: session.id },
    })
  }

  function renderWorktree(entry: InboxHostEntry, worktreeNode: InboxHostWorktree): ReactNode {
    const key = `${entry.key}:${worktreeNode.worktree.id}`
    const hasSessions = worktreeNode.sessions.length > 0
    const expanded = hasSessions && (searching || expandedWorktrees.has(key))
    const summary = worktreeSummary(worktreeNode.sessions)
    const summaryColor = toneColor(theme, summary.tone)
    const content = (
      <View
        style={[
          styles.worktreeRow,
          expanded ? { backgroundColor: theme.raised, borderColor: theme.border } : { borderColor: 'transparent' },
        ]}
      >
        <GitBranch size={15} color={theme.faint} />
        <View style={styles.worktreeMain}>
          <View style={styles.worktreeNameRow}>
            <Text style={[styles.worktreeName, { color: theme.text }]} numberOfLines={1}>
              {worktreeNode.worktree.branch || worktreeNode.worktree.path}
            </Text>
            {worktreeNode.worktree.kind === 'primary' ? (
              <View style={[styles.tag, { borderColor: theme.border }]}>
                <Text style={[styles.tagText, { color: theme.faint }]}>primary</Text>
              </View>
            ) : null}
          </View>
          <View style={styles.worktreeSubRow}>
            <StatusDot color={summaryColor} size={6} />
            <Text style={[styles.worktreeSub, { color: theme.muted }]} numberOfLines={1}>{summary.label}</Text>
          </View>
        </View>
        {hasSessions ? (
          expanded
            ? <ChevronDown size={15} color={theme.faint} />
            : <ChevronRight size={15} color={theme.faint} />
        ) : null}
      </View>
    )
    return (
      <View key={worktreeNode.worktree.id}>
        {hasSessions ? (
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel={`${expanded ? 'Hide' : 'Show'} sessions in ${worktreeNode.worktree.branch}`}
            scaleTo={0.99}
            onPress={() => toggleWorktree(key)}
          >
            {content}
          </PressableScale>
        ) : content}
        {expanded ? (
          <View style={[styles.sessionList, { borderColor: theme.border }]}>
            {worktreeNode.sessions.map((session) => (
              <PressableScale
                key={session.id}
                accessibilityRole="button"
                accessibilityLabel={`Open ${session.title || harnessLabel(session.harness)}`}
                scaleTo={0.99}
                onPress={() => openSession(entry, session)}
                style={styles.sessionRow}
              >
                <HarnessBadge harness={session.harness} size={22} />
                <View style={styles.sessionMain}>
                  <Text style={[styles.sessionTitle, { color: theme.text }]} numberOfLines={1}>
                    {session.title || harnessLabel(session.harness)}
                  </Text>
                  <Text style={[styles.sessionMeta, { color: theme.muted }]} numberOfLines={1}>
                    {harnessLabel(session.harness)}
                    {session.activity?.state && session.activity.state !== 'unknown'
                      ? ` · ${session.activity.state}`
                      : ''}
                  </Text>
                </View>
                <Pill label={session.state} tone={sessionPillTone(session.state)} />
              </PressableScale>
            ))}
          </View>
        ) : null}
      </View>
    )
  }

  const showFootnote = !loading && !searching && fleetHosts.length > 0

  return (
    <Screen edges={['top', 'left', 'right']}>
      <HomeHeader status={hostStatus} />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={(
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void refresh()}
            tintColor={theme.muted}
            colors={[theme.muted]}
            progressBackgroundColor={theme.panel}
          />
        )}
      >
        <View style={styles.titleRow}>
          <Text style={[styles.pageTitle, { color: theme.text }]}>Hosts</Text>
        </View>

        <View style={styles.toolbar}>
          <View style={[styles.searchPill, { borderColor: theme.border, backgroundColor: theme.panel }]}>
            <Search size={16} color={theme.faint} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search hosts, worktrees…"
              placeholderTextColor={theme.faint}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.searchInput, searchInputWebReset, { color: theme.text }]}
            />
            {query !== '' ? (
              <PressableScale
                accessibilityRole="button"
                accessibilityLabel="Clear search"
                hitSlop={8}
                scaleTo={0.92}
                onPress={() => setQuery('')}
                style={styles.clearButton}
              >
                <X size={15} color={theme.muted} />
              </PressableScale>
            ) : null}
          </View>
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel="Add host"
            hitSlop={3}
            scaleTo={0.95}
            onPress={() => router.push('/add-host')}
            style={[styles.addButton, { borderColor: theme.border, backgroundColor: theme.panel }]}
          >
            <Plus size={19} color={theme.muted} />
          </PressableScale>
        </View>

        {loading && fleetHosts.length === 0 ? (
          <View style={styles.loading}>
            <ActivityIndicator color={theme.muted} />
          </View>
        ) : hosts.length === 0 ? (
          <EmptyState
            title="Pair a desktop"
            body="Open iCode on your computer, go to Settings → Mobile, and scan the QR code from this phone."
            action={<Button title="Add host" onPress={() => router.push('/add-host')} />}
          />
        ) : fleetHosts.length === 0 ? (
          <EmptyState
            title="No hosts connected"
            body="Start iCode on the desktop and connect at least one host (for example this PC or a WSL distro)."
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No matches"
            body={`No hosts, worktrees, or sessions match “${query.trim()}”.`}
            action={<Button title="Clear search" variant="secondary" onPress={() => setQuery('')} />}
          />
        ) : (
          <View style={styles.hostList}>
            {filtered.map((entry, hostIndex) => {
              const online = entry.host.online
              const hostCollapsed = !searching && collapsedHosts.has(entry.key)
              return (
                <View key={entry.key}>
                  {hostIndex > 0 ? <View style={[styles.hostDivider, { backgroundColor: theme.border }]} /> : null}
                  <View style={{ opacity: online ? 1 : 0.62 }}>
                    <PressableScale
                      accessibilityRole="button"
                      accessibilityLabel={`${hostCollapsed ? 'Expand' : 'Collapse'} ${entry.host.name}`}
                      disabled={!online}
                      scaleTo={0.99}
                      onPress={() => toggleHost(entry.key)}
                      style={styles.hostHead}
                    >
                      <StatusDot color={online ? theme.green : theme.faint} size={7} />
                      <Text style={[styles.hostName, { color: theme.text }]} numberOfLines={1}>
                        {entry.host.name}
                      </Text>
                      <Text style={[styles.hostMeta, { color: theme.muted }]} numberOfLines={1}>
                        {[platformLabel(entry.host.platform), online ? 'online' : 'offline'].filter(Boolean).join(' · ')}
                      </Text>
                      {online ? (
                        hostCollapsed
                          ? <ChevronRight size={16} color={theme.faint} />
                          : <ChevronDown size={16} color={theme.faint} />
                      ) : null}
                    </PressableScale>

                    {!hostCollapsed && online ? (
                      entry.repos.length === 0 ? (
                        <Text style={[styles.emptyRepos, { color: theme.faint }]}>No repositories on this host.</Text>
                      ) : (
                        entry.repos.map((repoNode) => {
                          const repoKey = `${entry.key}:${repoNode.repo.id}`
                          const repoCollapsed = !searching && collapsedRepos.has(repoKey)
                          return (
                            <View key={repoNode.repo.id}>
                              <PressableScale
                                accessibilityRole="button"
                                accessibilityLabel={`${repoCollapsed ? 'Expand' : 'Collapse'} ${repoNode.repo.name}`}
                                scaleTo={0.99}
                                onPress={() => toggleRepo(repoKey)}
                                style={styles.repoRow}
                              >
                                <Folder size={16} color={theme.muted} />
                                <Text style={[styles.repoName, { color: theme.text }]} numberOfLines={1}>
                                  {repoNode.repo.name}
                                </Text>
                                {!repoNode.repo.available ? (
                                  <Pill label="Unavailable" />
                                ) : (
                                  <Text style={[styles.repoCount, { color: theme.faint }]}>
                                    {repoNode.worktrees.length} worktree{repoNode.worktrees.length === 1 ? '' : 's'}
                                  </Text>
                                )}
                              </PressableScale>
                              {!repoCollapsed ? (
                                repoNode.worktrees.length === 0
                                  ? <Text style={[styles.emptyWorktrees, { color: theme.faint }]}>No worktrees</Text>
                                  : repoNode.worktrees.map((worktreeNode) => renderWorktree(entry, worktreeNode))
                              ) : null}
                            </View>
                          )
                        })
                      )
                    ) : null}
                  </View>
                </View>
              )
            })}
          </View>
        )}

        {showFootnote ? (
          <Text style={[styles.footnote, { color: theme.faint }]}>
            Hosts and worktrees mirror the desktop tree. Tap a worktree to show its sessions.
          </Text>
        ) : null}
      </ScrollView>
    </Screen>
  )
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: spacing.lg,
    paddingBottom: 32,
  },
  titleRow: {
    paddingHorizontal: 2,
    paddingTop: 8,
    paddingBottom: 8,
  },
  pageTitle: {
    fontSize: 26,
    lineHeight: 29,
    fontWeight: '600',
    letterSpacing: -0.8,
  },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 2,
    paddingTop: 2,
    paddingBottom: 8,
  },
  searchPill: {
    flex: 1,
    height: 38,
    borderRadius: 9,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 10,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    paddingVertical: 0,
  },
  clearButton: {
    width: 26,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addButton: {
    width: 38,
    height: 38,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loading: {
    paddingVertical: 60,
    alignItems: 'center',
  },
  hostList: {
    paddingTop: 2,
  },
  hostDivider: {
    height: StyleSheet.hairlineWidth,
    marginTop: 10,
  },
  hostHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 2,
    paddingTop: 11,
    paddingBottom: 5,
    minHeight: 40,
  },
  hostName: {
    fontSize: 14.5,
    fontWeight: '600',
    letterSpacing: -0.1,
    flexShrink: 1,
  },
  hostMeta: {
    fontSize: 12,
    flex: 1,
    minWidth: 0,
  },
  repoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginLeft: 15,
    paddingHorizontal: 2,
    paddingVertical: 7,
    minHeight: 38,
  },
  repoName: {
    fontSize: 13.5,
    fontWeight: '500',
    flexShrink: 1,
  },
  repoCount: {
    marginLeft: 'auto',
    fontSize: 11.5,
  },
  worktreeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginLeft: 21,
    marginBottom: 4,
    paddingHorizontal: 9,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    minHeight: 44,
  },
  worktreeMain: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  worktreeNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  worktreeName: {
    fontFamily: 'monospace',
    fontSize: 12.5,
    flexShrink: 1,
  },
  tag: {
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  tagText: {
    fontSize: 10,
  },
  worktreeSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  worktreeSub: {
    fontSize: 11.5,
    flex: 1,
    minWidth: 0,
  },
  sessionList: {
    marginLeft: 30,
    marginBottom: 6,
    borderLeftWidth: StyleSheet.hairlineWidth,
    paddingLeft: 10,
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 7,
    paddingRight: 4,
    minHeight: 44,
  },
  sessionMain: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  sessionTitle: {
    fontSize: 13.5,
    fontWeight: '500',
    letterSpacing: -0.05,
  },
  sessionMeta: {
    fontSize: 11.5,
  },
  emptyRepos: {
    paddingLeft: 17,
    paddingTop: 4,
    paddingBottom: 8,
    fontSize: 12.5,
  },
  emptyWorktrees: {
    marginLeft: 23,
    paddingTop: 4,
    paddingBottom: 8,
    fontSize: 12,
  },
  footnote: {
    marginTop: 14,
    paddingHorizontal: 2,
    fontSize: 12,
    lineHeight: 18,
  },
})
