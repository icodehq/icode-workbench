import { useRouter } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { HomeHeader } from '../../src/components/HomeHeader'
import { Button, EmptyState, Notice, Screen } from '../../src/components/ui'
import { useInbox, type InboxItem } from '../../src/fleet/InboxProvider'
import { formatElapsed, harnessLabel } from '../../src/fleet/display'
import { useHostCatalog } from '../../src/hosts/HostCatalogProvider'
import { AttentionCard, SessionLine } from '../../src/inbox/InboxCards'
import { useTheme } from '../../src/theme/ThemeProvider'
import { spacing } from '../../src/theme/tokens'
import { errorMessage } from '../../src/transport/errors'

function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

function SectionHeader({ title, meta }: { title: string; meta?: string }) {
  const theme = useTheme()
  return (
    <View style={styles.sectionHeader}>
      <Text style={[styles.sectionTitle, { color: theme.muted }]}>{title}</Text>
      {meta !== undefined && meta !== '' ? (
        <Text style={[styles.sectionMeta, { color: theme.faint }]}>{meta}</Text>
      ) : null}
    </View>
  )
}

function Divider() {
  const theme = useTheme()
  return <View style={[styles.divider, { backgroundColor: theme.border }]} />
}

export default function InboxScreen() {
  const theme = useTheme()
  const router = useRouter()
  const { hosts } = useHostCatalog()
  const {
    items,
    working,
    hostStatus,
    requests,
    loading,
    refreshing,
    offlineDesktops,
    refresh,
    dismiss,
    markRead,
    setActiveSession,
    respondPermission,
    respondQuestion,
  } = useInbox()
  const [error, setError] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const now = useNow()

  useEffect(() => {
    setActiveSession(null)
  }, [setActiveSession])

  const needsYou = items.filter((item) => item.tone !== 'success')
  const done = items.filter((item) => item.tone === 'success')
  const needsYouHosts = new Set(needsYou.map((item) => `${item.instanceId}:${item.hostId}`)).size
  const nothingToShow = needsYou.length === 0 && working.length === 0 && done.length === 0

  const openItem = useCallback((item: InboxItem) => {
    markRead(item)
    if (item.dismissible) {
      void dismiss(item).catch(() => undefined)
    }
    router.push({
      pathname: '/session/[instanceId]/[hostId]/[sessionId]',
      params: { instanceId: item.instanceId, hostId: item.hostId, sessionId: item.session.id },
    })
  }, [dismiss, markRead, router])

  const dismissItem = useCallback((item: InboxItem) => {
    if (busyKey !== null) return
    setBusyKey(item.key)
    setError(null)
    void dismiss(item)
      .catch((cause: unknown) => {
        setError(errorMessage(cause, 'Could not dismiss this item.'))
      })
      .finally(() => {
        setBusyKey(null)
      })
  }, [busyKey, dismiss])

  const openWorking = useCallback((instanceId: string, hostId: string, sessionId: string) => {
    router.push({
      pathname: '/session/[instanceId]/[hostId]/[sessionId]',
      params: { instanceId, hostId, sessionId },
    })
  }, [router])

  return (
    <Screen edges={['top', 'left', 'right']}>
      <HomeHeader status={hostStatus} />
      <ScrollView
        contentContainerStyle={styles.content}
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
          <Text style={[styles.pageTitle, { color: theme.text }]}>Inbox</Text>
          {needsYou.length > 0 ? (
            <View style={[styles.countBadge, { backgroundColor: theme.orangeSoft }]}>
              <Text style={[styles.countBadgeText, { color: theme.orange }]}>{needsYou.length}</Text>
            </View>
          ) : null}
        </View>

        {error !== null ? <Notice message={error} /> : null}
        {offlineDesktops > 0 && hosts.length > 0 ? (
          <Notice
            tone="info"
            message={`${offlineDesktops} paired desktop${offlineDesktops === 1 ? ' is' : 's are'} offline. Their sessions stay hidden until they reconnect.`}
          />
        ) : null}

        {loading ? (
          <View style={styles.loading}>
            <ActivityIndicator color={theme.muted} />
          </View>
        ) : hosts.length === 0 ? (
          <EmptyState
            title="Pair a desktop"
            body="Open iCode on your computer, go to Settings → Mobile, and scan the QR code from this phone."
            action={<Button title="Add host" onPress={() => router.push('/add-host')} />}
          />
        ) : nothingToShow ? (
          <EmptyState
            title="All caught up"
            body="Sessions waiting for you or finishing up will appear here."
            action={(
              <Button
                title="Open hosts"
                variant="secondary"
                onPress={() => router.navigate('/hosts')}
              />
            )}
          />
        ) : (
          <>
            {needsYou.length > 0 ? (
              <>
                <SectionHeader
                  title="Needs you now"
                  meta={`across ${needsYouHosts} host${needsYouHosts === 1 ? '' : 's'}`}
                />
                <View style={styles.cardList}>
                  {needsYou.map((item) => (
                    <AttentionCard
                      key={item.key}
                      item={item}
                      request={requests[item.key]}
                      now={now}
                      busy={busyKey === item.key}
                      onOpen={() => openItem(item)}
                      onDismiss={() => dismissItem(item)}
                      onPermission={(requestId, decision) => respondPermission(item, requestId, decision)}
                      onQuestion={(requestId, answers) => respondQuestion(item, requestId, answers)}
                    />
                  ))}
                </View>
              </>
            ) : null}

            {working.length > 0 ? (
              <>
                <SectionHeader
                  title="Working now"
                  meta={`${working.length} session${working.length === 1 ? '' : 's'}`}
                />
                <View>
                  {working.map((entry, index) => (
                    <View key={entry.key}>
                      {index > 0 ? <Divider /> : null}
                      <SessionLine
                        harness={entry.session.harness}
                        title={entry.session.title || harnessLabel(entry.session.harness)}
                        hostName={entry.host.name}
                        branch={entry.worktree?.branch ?? ''}
                        statusLabel="working"
                        statusTone="green"
                        time={formatElapsed(
                          entry.session.activity?.since ?? (Date.parse(entry.session.updatedAt) || 0),
                          now,
                        )}
                        onPress={() => openWorking(entry.instanceId, entry.hostId, entry.session.id)}
                      />
                    </View>
                  ))}
                </View>
              </>
            ) : null}

            {done.length > 0 ? (
              <>
                <SectionHeader title="Done" meta={String(done.length)} />
                <View>
                  {done.map((item, index) => (
                    <View key={item.key}>
                      {index > 0 ? <Divider /> : null}
                      <SessionLine
                        harness={item.session.harness}
                        title={item.session.title || harnessLabel(item.session.harness)}
                        hostName={item.host.name}
                        branch={item.worktree?.branch ?? ''}
                        statusLabel={item.label.toLowerCase()}
                        statusTone="green"
                        time={formatElapsed(item.at, now)}
                        onPress={() => openItem(item)}
                      />
                    </View>
                  ))}
                </View>
              </>
            ) : null}

            {needsYou.length === 0 && (working.length > 0 || done.length > 0) ? (
              <Text style={[styles.calmLine, { color: theme.muted }]}>
                Nothing needs you right now.
              </Text>
            ) : null}
          </>
        )}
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
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 2,
    paddingTop: 8,
    paddingBottom: 10,
  },
  pageTitle: {
    fontSize: 26,
    lineHeight: 29,
    fontWeight: '600',
    letterSpacing: -0.8,
  },
  countBadge: {
    height: 20,
    minWidth: 20,
    paddingHorizontal: 6,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
    paddingTop: 10,
    paddingBottom: 7,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
  sectionMeta: {
    fontSize: 11.5,
    fontWeight: '500',
  },
  cardList: {
    gap: 8,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
  loading: {
    paddingVertical: 60,
    alignItems: 'center',
  },
  calmLine: {
    marginTop: 8,
    paddingHorizontal: 2,
    fontSize: 13,
    lineHeight: 18,
  },
})
