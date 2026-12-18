import { useEffect, useState } from 'react'
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native'
import type { ChatRequest } from '@shared/client/types/chat'
import { HarnessBadge } from '../components/HarnessBadge'
import { Button, Notice, PressableScale, StatusDot } from '../components/ui'
import { errorHaptic, successHaptic } from '../haptics'
import type { InboxItem } from '../fleet/InboxProvider'
import { formatElapsed, harnessLabel, withAlpha } from '../fleet/display'
import { useTheme } from '../theme/ThemeProvider'
import { errorMessage } from '../transport/errors'
import { SwipeActionRow } from './SwipeActionRow'

interface QuestionOption {
  label: string
  description?: string
  recommended?: boolean
}

function payloadOf(request: ChatRequest): Record<string, any> {
  return request.payload !== null && typeof request.payload === 'object'
    ? request.payload as Record<string, any>
    : {}
}

function questionOptions(payload: Record<string, any>): QuestionOption[] {
  if (!Array.isArray(payload.options)) return []
  const out: QuestionOption[] = []
  for (const entry of payload.options) {
    if (typeof entry === 'string' && entry.trim() !== '') {
      out.push({ label: entry })
      continue
    }
    if (entry !== null && typeof entry === 'object') {
      const record = entry as Record<string, unknown>
      const label = typeof record.label === 'string' ? record.label : ''
      if (label === '') continue
      out.push({
        label,
        ...(typeof record.description === 'string' && record.description !== '' ? { description: record.description } : {}),
        ...(record.recommended === true ? { recommended: true } : {}),
      })
    }
  }
  return out
}

function worktreeParts(item: InboxItem): string[] {
  const parts: string[] = []
  if (item.worktree !== null) {
    if (item.worktree.repoName !== '') parts.push(item.worktree.repoName)
    if (item.worktree.branch !== '') parts.push(item.worktree.branch)
  }
  return parts
}

function toneColor(theme: ReturnType<typeof useTheme>, tone: InboxItem['tone']): string {
  if (tone === 'danger') return theme.red
  if (tone === 'success') return theme.green
  return theme.orange
}

function CardHead({ item, time }: { item: InboxItem; time: string }) {
  const theme = useTheme()
  return (
    <View style={styles.head}>
      <StatusDot color={toneColor(theme, item.tone)} size={6} />
      <Text style={[styles.harness, { color: theme.text }]} numberOfLines={1}>
        {harnessLabel(item.session.harness)}
      </Text>
      <Text style={[styles.host, { color: theme.muted }]} numberOfLines={1}>
        · {item.host.name}
      </Text>
      {time !== '' ? (
        <Text style={[styles.headTime, { color: theme.faint }]}>{time}</Text>
      ) : null}
    </View>
  )
}

function CardMeta({ item, now }: { item: InboxItem; now: number }) {
  const theme = useTheme()
  const parts = worktreeParts(item)
  if (item.session.activity?.state === 'waiting') {
    const elapsed = formatElapsed(item.at, now)
    if (elapsed !== '') parts.push(`waiting ${elapsed}`)
  }
  if (parts.length === 0) parts.push(item.session.title || harnessLabel(item.session.harness))
  return (
    <Text style={[styles.meta, { color: theme.muted }]} numberOfLines={1}>
      {parts.join(' · ')}
    </Text>
  )
}

export function AttentionCard({
  item,
  request,
  now,
  busy,
  onOpen,
  onDismiss,
  onPermission,
  onQuestion,
}: {
  item: InboxItem
  request: ChatRequest | null | undefined
  now: number
  busy: boolean
  onOpen: () => void
  onDismiss: () => void
  onPermission: (requestId: string, decision: 'allow' | 'always' | 'deny') => Promise<void>
  onQuestion: (requestId: string, answers: string[]) => Promise<void>
}) {
  const theme = useTheme()
  const [busyDecision, setBusyDecision] = useState<'allow' | 'always' | 'deny' | null>(null)
  const [busyOption, setBusyOption] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const requestId = request?.requestId ?? ''

  useEffect(() => {
    setError(null)
    setBusyDecision(null)
    setBusyOption(null)
  }, [requestId])

  const accent = toneColor(theme, item.tone)
  const borderColor = item.tone === 'danger' || item.tone === 'warning'
    ? withAlpha(accent, 0.42)
    : theme.border
  const time = formatElapsed(item.at, now)
  const inlineRequest = request !== undefined && request !== null
    && (request.kind === 'permission' || request.kind === 'question')

  async function answerPermission(decision: 'allow' | 'always' | 'deny'): Promise<void> {
    if (request === undefined || request === null || busyDecision !== null) return
    setBusyDecision(decision)
    setError(null)
    try {
      await onPermission(request.requestId, decision)
      successHaptic()
    } catch (cause) {
      errorHaptic()
      setError(errorMessage(cause, 'The decision could not be sent.'))
    } finally {
      setBusyDecision(null)
    }
  }

  async function answerQuestion(index: number, option: QuestionOption): Promise<void> {
    if (request === undefined || request === null || busyOption !== null) return
    setBusyOption(index)
    setError(null)
    try {
      await onQuestion(request.requestId, [option.label])
      successHaptic()
    } catch (cause) {
      errorHaptic()
      setError(errorMessage(cause, 'The answer could not be sent.'))
    } finally {
      setBusyOption(null)
    }
  }

  if (inlineRequest) {
    const payload = payloadOf(request)
    if (request.kind === 'question') {
      const options = questionOptions(payload)
      const inlineAnswerable = options.length > 0 && payload.multiple !== true
      return (
        <View style={[styles.card, { borderColor, backgroundColor: theme.panel }]}>
          <View style={styles.body}>
            <CardHead item={item} time={time} />
            <Text style={[styles.title, { color: theme.text }]}>
              {String(payload.question ?? payload.title ?? item.session.title ?? 'Question')}
            </Text>
            <CardMeta item={item} now={now} />
            {inlineAnswerable ? (
              <View style={styles.options}>
                {options.map((option, index) => {
                  const optionBusy = busyOption === index
                  const disabled = busyOption !== null
                  return (
                    <PressableScale
                      key={`${option.label}:${String(index)}`}
                      accessibilityRole="button"
                      accessibilityLabel={option.label}
                      disabled={disabled}
                      scaleTo={0.99}
                      onPress={() => void answerQuestion(index, option)}
                      style={[
                        styles.option,
                        {
                          borderColor: option.recommended === true ? theme.borderStrong : theme.border,
                          backgroundColor: theme.raised,
                          opacity: disabled && !optionBusy ? 0.55 : 1,
                        },
                      ]}
                    >
                      <Text style={[styles.optionKey, { color: theme.faint }]}>{index + 1}</Text>
                      <View style={styles.optionMain}>
                        <Text style={[styles.optionLabel, { color: theme.text }]}>{option.label}</Text>
                        {option.description !== undefined ? (
                          <Text style={[styles.optionDescription, { color: theme.muted }]}>{option.description}</Text>
                        ) : null}
                      </View>
                      {option.recommended === true ? (
                        <Text style={[styles.recommended, { color: theme.green }]}>recommended</Text>
                      ) : null}
                      {optionBusy ? <ActivityIndicator size="small" color={theme.muted} /> : null}
                    </PressableScale>
                  )
                })}
              </View>
            ) : (
              <View style={styles.actions}>
                <Button
                  title="Open in chat"
                  variant="secondary"
                  compact
                  hitSlop={4}
                  onPress={onOpen}
                />
              </View>
            )}
            {error !== null ? <View style={styles.error}><Notice message={error} /></View> : null}
          </View>
        </View>
      )
    }

    const command = typeof payload.command === 'string' ? payload.command : ''
    const path = typeof payload.path === 'string' ? payload.path : ''
    return (
      <View style={[styles.card, { borderColor, backgroundColor: theme.panel }]}>
        <View style={styles.body}>
          <CardHead item={item} time={time} />
          <Text style={[styles.title, { color: theme.text }]}>
            {String(payload.title ?? item.session.title ?? 'Permission')}
          </Text>
          {command !== '' || path !== '' ? (
            <View style={[styles.codePill, { borderColor: theme.border, backgroundColor: theme.raised }]}>
              <Text style={[styles.codeText, { color: theme.text }]} numberOfLines={1}>
                {command !== '' ? command : path}
              </Text>
            </View>
          ) : null}
          <CardMeta item={item} now={now} />
          {error !== null ? <View style={styles.error}><Notice message={error} /></View> : null}
          <View style={styles.actions}>
            <Button
              title="Deny"
              variant="ghost"
              compact
              hitSlop={4}
              loading={busyDecision === 'deny'}
              disabled={busyDecision !== null}
              onPress={() => void answerPermission('deny')}
            />
            <Button
              title="Allow once"
              compact
              hitSlop={4}
              loading={busyDecision === 'allow'}
              disabled={busyDecision !== null}
              onPress={() => void answerPermission('allow')}
            />
          </View>
        </View>
      </View>
    )
  }

  const title = item.session.title || harnessLabel(item.session.harness)
  const parts = worktreeParts(item)
  const genericBody = (
    <View style={styles.body}>
      <CardHead item={item} time={time} />
      <Text style={[styles.title, { color: theme.text }]} numberOfLines={2}>{title}</Text>
      <Text style={[styles.meta, { color: theme.muted }]} numberOfLines={2}>
        <Text style={{ color: accent, fontWeight: '600' }}>{item.label}</Text>
        {parts.length > 0 ? ` · ${parts.join(' · ')}` : ''}
      </Text>
    </View>
  )
  return (
    <View style={[styles.card, { borderColor, backgroundColor: theme.panel }]}>
      {item.dismissible ? (
        <SwipeActionRow
          accessibilityLabel={`Open ${title}`}
          onPress={onOpen}
          onDismiss={onDismiss}
          busy={busy}
        >
          {genericBody}
        </SwipeActionRow>
      ) : (
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={`Open ${title}`}
          scaleTo={0.99}
          onPress={onOpen}
        >
          {genericBody}
        </PressableScale>
      )}
    </View>
  )
}

/** Compact activity row shared by Working now and Done. */
export function SessionLine({
  harness,
  title,
  hostName,
  branch,
  statusLabel,
  statusTone,
  time,
  onPress,
}: {
  harness: string
  title: string
  hostName: string
  branch: string
  statusLabel: string
  statusTone: 'green' | 'orange' | 'faint'
  time: string
  onPress: () => void
}) {
  const theme = useTheme()
  const color = statusTone === 'green' ? theme.green : statusTone === 'orange' ? theme.orange : theme.faint
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={`Open ${title}`}
      scaleTo={0.99}
      onPress={onPress}
      style={styles.sessionRow}
    >
      <HarnessBadge harness={harness} size={26} />
      <View style={styles.sessionMain}>
        <View style={styles.sessionTitleRow}>
          <StatusDot color={color} size={6} />
          <Text style={[styles.sessionTitle, { color: theme.text }]} numberOfLines={1}>{title}</Text>
        </View>
        <View style={styles.sessionMetaRow}>
          <Text style={[styles.sessionHost, { color: theme.muted }]} numberOfLines={1}>{hostName}</Text>
          {branch !== '' ? (
            <>
              <Text style={[styles.metaSep, { color: theme.faint }]}>·</Text>
              <Text style={[styles.sessionBranch, { color: theme.faint }]} numberOfLines={1}>{branch}</Text>
            </>
          ) : null}
        </View>
      </View>
      <View style={styles.sessionSide}>
        <View style={styles.liveTag}>
          <StatusDot color={color} size={6} />
          <Text style={[styles.liveTagText, { color }]} numberOfLines={1}>{statusLabel}</Text>
        </View>
        {time !== '' ? <Text style={[styles.sessionTime, { color: theme.faint }]}>{time}</Text> : null}
      </View>
    </PressableScale>
  )
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 10,
    overflow: 'hidden',
  },
  body: {
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  harness: {
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 0,
  },
  host: {
    fontSize: 12,
    flexShrink: 1,
  },
  headTime: {
    marginLeft: 'auto',
    fontSize: 11.5,
    flexShrink: 0,
    fontFamily: 'monospace',
  },
  title: {
    marginTop: 7,
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.1,
    lineHeight: 20,
  },
  meta: {
    marginTop: 5,
    fontSize: 12.5,
    lineHeight: 17,
  },
  codePill: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    marginTop: 7,
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 5,
    borderWidth: 1,
  },
  codeText: {
    fontFamily: 'monospace',
    fontSize: 12,
    lineHeight: 16,
  },
  options: {
    marginTop: 9,
    gap: 6,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 7,
    paddingHorizontal: 9,
    paddingVertical: 8,
    minHeight: 40,
  },
  optionKey: {
    fontFamily: 'monospace',
    fontSize: 11,
    width: 12,
  },
  optionMain: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  optionLabel: {
    fontSize: 13.5,
    fontWeight: '500',
    lineHeight: 18,
  },
  optionDescription: {
    fontSize: 12,
    lineHeight: 16,
  },
  recommended: {
    fontSize: 10.5,
    fontWeight: '600',
    flexShrink: 0,
  },
  actions: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    flexWrap: 'wrap',
    gap: 8,
  },
  error: {
    marginTop: 8,
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 2,
    minHeight: 56,
  },
  sessionMain: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  sessionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sessionTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    fontWeight: '600',
    letterSpacing: -0.1,
    lineHeight: 19,
  },
  sessionMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minWidth: 0,
  },
  sessionHost: {
    fontSize: 12,
    flexShrink: 0,
    maxWidth: '55%',
  },
  metaSep: {
    fontSize: 12,
    flexShrink: 0,
  },
  sessionBranch: {
    flexShrink: 1,
    fontFamily: 'monospace',
    fontSize: 11.5,
  },
  sessionSide: {
    alignItems: 'flex-end',
    gap: 4,
    flexShrink: 0,
    paddingTop: 1,
  },
  liveTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  liveTagText: {
    fontSize: 11.5,
    fontWeight: '500',
  },
  sessionTime: {
    fontSize: 11,
    fontFamily: 'monospace',
  },
})
