import { useEffect, useState, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { ArrowUp, Paperclip, X } from 'lucide-react-native'
import type { ChatSessionStore } from '@shared/chat/store'
import type { ChatTranscriptState } from '@shared/chat/types'
import type { ChatAttachment } from '@shared/client/types/chat'
import { Button, Notice, PressableScale, StatusDot } from '../components/ui'
import { errorHaptic, impactHaptic } from '../haptics'
import { harnessLabel } from '../fleet/display'
import { useTheme } from '../theme/ThemeProvider'
import { spacing } from '../theme/tokens'
import { errorMessage } from '../transport/errors'
import type { HostClient } from '../transport/host-client'
import {
  deleteSessionAttachment,
  fetchSessionCommands,
  fetchWorktreeFileIndex,
  previewSessionAttachment,
  uploadSessionAttachment,
  type SessionCommand,
} from './api'
import { pickDocument, pickImageFromLibrary, takePhoto, type PickedAttachment } from './attachments'
import { formatFileSize } from './format'

type AttachKind = 'library' | 'camera' | 'document'
type ComposerPanel = 'attach' | 'commands' | 'mentions' | null

function AttachmentChip({
  client,
  hostId,
  sessionId,
  attachment,
  localUri,
  removing,
  onRemove,
}: {
  client: HostClient
  hostId: string
  sessionId: string
  attachment: ChatAttachment
  localUri: string | undefined
  removing: boolean
  onRemove: () => void
}) {
  const theme = useTheme()
  const [remoteUri, setRemoteUri] = useState<string | null>(null)
  const uri = localUri ?? remoteUri
  useEffect(() => {
    if (localUri !== undefined || remoteUri !== null) return
    if (!attachment.mime.startsWith('image/')) return
    let alive = true
    previewSessionAttachment(client, hostId, sessionId, attachment.attachmentId)
      .then((result) => {
        if (alive) setRemoteUri(`data:${result.mime};base64,${result.base64}`)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [attachment.attachmentId, attachment.mime, client, hostId, localUri, remoteUri, sessionId])
  const size = formatFileSize(attachment.size)
  return (
    <View style={[styles.chip, { borderColor: theme.border, backgroundColor: theme.canvas }]}>
      {uri !== null && uri !== undefined ? (
        <Image source={{ uri }} style={styles.chipImage} />
      ) : (
        <View style={[styles.chipIcon, { backgroundColor: theme.raised }]}>
          <Paperclip size={14} color={theme.muted} />
        </View>
      )}
      <View style={styles.chipText}>
        <Text style={[styles.chipName, { color: theme.text }]} numberOfLines={1}>{attachment.name}</Text>
        {size !== '' ? <Text style={[styles.chipMeta, { color: theme.faint }]}>{size}</Text> : null}
      </View>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`Remove ${attachment.name}`}
        disabled={removing}
        hitSlop={6}
        scaleTo={0.92}
        onPress={onRemove}
        style={[styles.chipRemove, { opacity: removing ? 0.4 : 1 }]}
      >
        <X size={14} color={theme.muted} />
      </PressableScale>
    </View>
  )
}

function ToolGlyph({
  label,
  onPress,
  disabled = false,
  active = false,
  children,
}: {
  label: string
  onPress: () => void
  disabled?: boolean
  active?: boolean
  children: ReactNode
}) {
  const theme = useTheme()
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      disabled={disabled}
      hitSlop={5}
      scaleTo={0.92}
      onPress={onPress}
      style={[
        styles.toolGlyph,
        {
          backgroundColor: active ? theme.raised : 'transparent',
          opacity: disabled ? 0.45 : 1,
        },
      ]}
    >
      {children}
    </PressableScale>
  )
}

function MenuRow({
  label,
  detail,
  onPress,
}: {
  label: string
  detail?: string
  onPress: () => void
}) {
  const theme = useTheme()
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      scaleTo={0.99}
      onPress={onPress}
      style={styles.menuRow}
    >
      <Text style={[styles.menuLabel, { color: theme.text }]} numberOfLines={1}>{label}</Text>
      {detail !== undefined && detail !== '' ? (
        <Text style={[styles.menuDetail, { color: theme.faint }]} numberOfLines={1}>{detail}</Text>
      ) : null}
    </PressableScale>
  )
}

export function Composer({
  store,
  state,
  client,
  hostId,
  sessionId,
  worktreeId,
  harness,
  onError,
}: {
  store: ChatSessionStore
  state: ChatTranscriptState
  client: HostClient
  hostId: string
  sessionId: string
  worktreeId: string
  harness: string
  onError?: (message: string | null) => void
}) {
  const theme = useTheme()
  const [text, setText] = useState('')
  const [inputHeight, setInputHeight] = useState(0)
  const [sending, setSending] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [busyQueueId, setBusyQueueId] = useState<string | null>(null)
  const [panel, setPanel] = useState<ComposerPanel>(null)
  const [commands, setCommands] = useState<SessionCommand[] | null>(null)
  const [commandsLoading, setCommandsLoading] = useState(false)
  const [commandsError, setCommandsError] = useState<string | null>(null)
  const [files, setFiles] = useState<string[] | null>(null)
  const [filesLoading, setFilesLoading] = useState(false)
  const [filesError, setFilesError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [localPreviews, setLocalPreviews] = useState<Record<string, string>>({})

  function reportError(message: string | null): void {
    setError(message)
    onError?.(message)
  }

  function clearPreview(attachmentId: string): void {
    setLocalPreviews((current) => {
      if (current[attachmentId] === undefined) return current
      const next = { ...current }
      delete next[attachmentId]
      return next
    })
  }

  async function addPicked(picked: PickedAttachment | null): Promise<void> {
    setPanel(null)
    if (picked === null) return
    setUploading(true)
    reportError(null)
    try {
      const result = await uploadSessionAttachment(client, hostId, sessionId, {
        name: picked.name,
        mime: picked.mime,
        base64: picked.base64,
      })
      if (picked.previewUri !== undefined) {
        setLocalPreviews((current) => ({ ...current, [result.attachmentId]: picked.previewUri! }))
      }
      await store.reloadAttachments()
    } catch (cause) {
      errorHaptic()
      reportError(errorMessage(cause, 'Could not upload the attachment.'))
    } finally {
      setUploading(false)
    }
  }

  function chooseAttachment(kind: AttachKind): void {
    const pick = kind === 'library'
      ? pickImageFromLibrary
      : kind === 'camera'
        ? takePhoto
        : pickDocument
    void pick().then(addPicked).catch((cause: unknown) => {
      setPanel(null)
      errorHaptic()
      reportError(errorMessage(cause, 'Could not open the attachment picker.'))
    })
  }

  async function removeAttachment(attachmentId: string): Promise<void> {
    if (removingId !== null) return
    setRemovingId(attachmentId)
    reportError(null)
    try {
      await deleteSessionAttachment(client, hostId, sessionId, attachmentId)
      clearPreview(attachmentId)
      await store.reloadAttachments()
    } catch (cause) {
      errorHaptic()
      reportError(errorMessage(cause, 'Could not remove the attachment.'))
    } finally {
      setRemovingId(null)
    }
  }

  async function loadCommands(): Promise<void> {
    setCommandsLoading(true)
    setCommandsError(null)
    try {
      setCommands(await fetchSessionCommands(client, hostId, sessionId))
    } catch (cause) {
      setCommandsError(errorMessage(cause, 'Could not load commands.'))
    } finally {
      setCommandsLoading(false)
    }
  }

  async function loadFiles(): Promise<void> {
    if (worktreeId === '') {
      setFiles([])
      return
    }
    setFilesLoading(true)
    setFilesError(null)
    try {
      setFiles(await fetchWorktreeFileIndex(client, hostId, worktreeId, '', 40))
    } catch (cause) {
      setFilesError(errorMessage(cause, 'Could not load files.'))
    } finally {
      setFilesLoading(false)
    }
  }

  function togglePanel(next: Exclude<ComposerPanel, null>): void {
    impactHaptic()
    setPanel((current) => (current === next ? null : next))
    if (next === 'commands' && commands === null && !commandsLoading) void loadCommands()
    if (next === 'mentions' && files === null && !filesLoading) void loadFiles()
  }

  function insertToken(token: string): void {
    setText((current) => {
      const trimmed = current.replace(/\s+$/u, '')
      return trimmed === '' ? token : `${trimmed} ${token}`
    })
    setPanel(null)
    impactHaptic()
  }

  const attachmentIds = state.attachments.map((attachment) => attachment.attachmentId)
  const canSend = !sending && !uploading && (text.trim() !== '' || attachmentIds.length > 0)

  async function send(): Promise<void> {
    if (!canSend) return
    setSending(true)
    setPanel(null)
    reportError(null)
    try {
      await store.sendPrompt(text.trim(), attachmentIds)
      setText('')
      setInputHeight(0)
      for (const id of attachmentIds) clearPreview(id)
      impactHaptic()
    } catch (cause) {
      errorHaptic()
      reportError(errorMessage(cause, 'Could not send the message.'))
    } finally {
      setSending(false)
    }
  }

  async function queueAction(queueId: string, action: () => Promise<unknown>): Promise<void> {
    if (busyQueueId !== null) return
    setBusyQueueId(queueId)
    reportError(null)
    try {
      await action()
    } catch (cause) {
      errorHaptic()
      reportError(errorMessage(cause, 'Could not update the queue.'))
    } finally {
      setBusyQueueId(null)
    }
  }

  const inputStyleHeight = inputHeight > 0 ? Math.min(120, Math.max(24, inputHeight)) : 24
  const agentName = harnessLabel(harness)

  return (
    <View style={[styles.dock, { borderTopColor: theme.border, backgroundColor: theme.panel }]}>
      {state.queuePause !== null && state.queue.length > 0 ? (
        <View style={[styles.queueBanner, { borderColor: theme.border, backgroundColor: theme.orangeSoft }]}>
          <Text style={[styles.queueBannerText, { color: theme.orange }]}>
            Queue paused{state.queuePause.reason !== '' ? ` · ${state.queuePause.reason}` : ''}
          </Text>
          <Button
            title="Resume"
            variant="secondary"
            compact
            disabled={busyQueueId !== null}
            onPress={() => {
              const first = state.queue[0]
              void queueAction(first?.queueId ?? 'resume', () => store.resumeQueue())
            }}
          />
        </View>
      ) : null}
      {state.queue.length > 0 ? (
        <View style={styles.queueList}>
          {state.queue.map((item) => (
            <View key={item.queueId} style={[styles.queueItem, { borderColor: theme.border, backgroundColor: theme.canvas }]}>
              <Text style={[styles.queueItemText, { color: theme.text }]} numberOfLines={2}>{item.text}</Text>
              <View style={styles.queueActions}>
                <QueueAction
                  label="Steer"
                  disabled={busyQueueId !== null}
                  onPress={() => void queueAction(item.queueId, () => store.steerQueued(item.queueId))}
                />
                <QueueAction
                  label="Send now"
                  disabled={busyQueueId !== null}
                  onPress={() => void queueAction(item.queueId, () => store.sendQueued(item.queueId))}
                />
                <QueueAction
                  label="Remove"
                  danger
                  disabled={busyQueueId !== null}
                  onPress={() => void queueAction(item.queueId, () => store.deleteQueued(item.queueId))}
                />
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {state.attachments.length > 0 || uploading ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.attachmentStrip}
        >
          {state.attachments.map((attachment) => (
            <AttachmentChip
              key={attachment.attachmentId}
              client={client}
              hostId={hostId}
              sessionId={sessionId}
              attachment={attachment}
              localUri={localPreviews[attachment.attachmentId]}
              removing={removingId === attachment.attachmentId}
              onRemove={() => void removeAttachment(attachment.attachmentId)}
            />
          ))}
          {uploading ? (
            <View style={[styles.chip, { borderColor: theme.border, backgroundColor: theme.canvas }]}>
              <ActivityIndicator size="small" color={theme.muted} />
              <Text style={[styles.chipMeta, { color: theme.muted }]}>Uploading…</Text>
            </View>
          ) : null}
        </ScrollView>
      ) : null}

      {error !== null ? (
        <View style={styles.errorRow}>
          <Notice message={error} />
        </View>
      ) : null}

      {panel === 'attach' ? (
        <View style={[styles.panel, { borderColor: theme.border, backgroundColor: theme.canvas }]}>
          <MenuRow label="Photo library" onPress={() => chooseAttachment('library')} />
          <MenuRow label="Take photo" onPress={() => chooseAttachment('camera')} />
          <MenuRow label="Choose file" onPress={() => chooseAttachment('document')} />
        </View>
      ) : null}

      {panel === 'commands' ? (
        <View style={[styles.panel, { borderColor: theme.border, backgroundColor: theme.canvas }]}>
          <View style={styles.panelHeader}>
            <Text style={[styles.panelTitle, { color: theme.muted }]}>Commands</Text>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel="Close commands"
              hitSlop={6}
              scaleTo={0.92}
              onPress={() => setPanel(null)}
            >
              <X size={14} color={theme.muted} />
            </PressableScale>
          </View>
          {commandsLoading ? (
            <View style={styles.panelState}><ActivityIndicator size="small" color={theme.muted} /></View>
          ) : null}
          {commandsError !== null ? (
            <Text style={[styles.panelError, { color: theme.red }]}>{commandsError}</Text>
          ) : null}
          {commands !== null && commands.length === 0 ? (
            <Text style={[styles.panelEmpty, { color: theme.faint }]}>No commands available.</Text>
          ) : null}
          {commands !== null && commands.length > 0 ? (
            <ScrollView style={styles.panelScroll} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
              {commands.map((command) => (
                <MenuRow
                  key={command.name}
                  label={`/${command.name}${command.argumentHint !== undefined && command.argumentHint !== '' ? ` ${command.argumentHint}` : ''}`}
                  detail={command.description ?? ''}
                  onPress={() => insertToken(`/${command.name} `)}
                />
              ))}
            </ScrollView>
          ) : null}
        </View>
      ) : null}

      {panel === 'mentions' ? (
        <View style={[styles.panel, { borderColor: theme.border, backgroundColor: theme.canvas }]}>
          <View style={styles.panelHeader}>
            <Text style={[styles.panelTitle, { color: theme.muted }]}>Mention a file</Text>
            <PressableScale
              accessibilityRole="button"
              accessibilityLabel="Close file mentions"
              hitSlop={6}
              scaleTo={0.92}
              onPress={() => setPanel(null)}
            >
              <X size={14} color={theme.muted} />
            </PressableScale>
          </View>
          {filesLoading ? (
            <View style={styles.panelState}><ActivityIndicator size="small" color={theme.muted} /></View>
          ) : null}
          {filesError !== null ? (
            <Text style={[styles.panelError, { color: theme.red }]}>{filesError}</Text>
          ) : null}
          {files !== null && files.length === 0 && !filesLoading ? (
            <Text style={[styles.panelEmpty, { color: theme.faint }]}>No files found in this worktree.</Text>
          ) : null}
          {files !== null && files.length > 0 ? (
            <ScrollView style={styles.panelScroll} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
              {files.map((path) => (
                <MenuRow key={path} label={`@${path}`} onPress={() => insertToken(`@${path} `)} />
              ))}
            </ScrollView>
          ) : null}
        </View>
      ) : null}

      <View style={[styles.composerBox, { borderColor: theme.borderStrong, backgroundColor: theme.canvas }]}>
        <TextInput
          value={text}
          onChangeText={setText}
          multiline
          placeholder={`Message ${agentName}…`}
          placeholderTextColor={theme.faint}
          selectionColor={theme.text}
          onContentSizeChange={(event) => setInputHeight(event.nativeEvent.contentSize.height)}
          scrollEnabled={inputStyleHeight >= 120}
          style={[
            styles.composerInput,
            {
              height: inputStyleHeight,
              color: theme.text,
            },
          ]}
        />
        <View style={styles.toolRow}>
          <ToolGlyph
            label="Add attachment"
            disabled={uploading}
            active={panel === 'attach'}
            onPress={() => togglePanel('attach')}
          >
            <Paperclip size={18} color={panel === 'attach' ? theme.text : theme.muted} />
          </ToolGlyph>
          <View style={[styles.harnessChip, { borderColor: theme.border, backgroundColor: theme.surface }]}>
            <StatusDot color={theme.green} size={5} />
            <Text style={[styles.harnessChipText, { color: theme.muted }]} numberOfLines={1}>{agentName}</Text>
          </View>
          <ToolGlyph
            label="Mention a file"
            active={panel === 'mentions'}
            onPress={() => togglePanel('mentions')}
          >
            <Text style={[styles.glyphText, { color: panel === 'mentions' ? theme.text : theme.muted }]}>@</Text>
          </ToolGlyph>
          <ToolGlyph
            label="Choose a command"
            active={panel === 'commands'}
            onPress={() => togglePanel('commands')}
          >
            <Text style={[styles.glyphText, { color: panel === 'commands' ? theme.text : theme.muted }]}>/</Text>
          </ToolGlyph>
          <View style={styles.spacer} />
          <PressableScale
            accessibilityRole="button"
            accessibilityLabel="Send message"
            disabled={!canSend}
            hitSlop={5}
            onPress={() => void send()}
            scaleTo={0.94}
            style={[
              styles.sendButton,
              { backgroundColor: canSend ? theme.accent : theme.raised, opacity: sending ? 0.6 : 1 },
            ]}
          >
            {sending
              ? <ActivityIndicator size="small" color={theme.muted} />
              : <ArrowUp size={17} color={canSend ? theme.onAccent : theme.faint} />}
          </PressableScale>
        </View>
      </View>
    </View>
  )
}

function QueueAction({
  label,
  onPress,
  disabled,
  danger = false,
}: {
  label: string
  onPress: () => void
  disabled: boolean
  danger?: boolean
}) {
  const theme = useTheme()
  return (
    <PressableScale
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      scaleTo={0.94}
      onPress={onPress}
      style={[styles.queueAction, { opacity: disabled ? 0.45 : 1 }]}
    >
      <Text style={[styles.queueActionText, { color: danger ? theme.red : theme.text }]}>{label}</Text>
    </PressableScale>
  )
}

const styles = StyleSheet.create({
  dock: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.sm + 2,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
    gap: spacing.sm,
  },
  queueBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  queueBannerText: {
    fontSize: 12.5,
    fontWeight: '600',
    flex: 1,
  },
  queueList: {
    gap: 6,
  },
  queueItem: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 4,
  },
  queueItemText: {
    fontSize: 13,
    lineHeight: 18,
  },
  queueActions: {
    flexDirection: 'row',
    gap: 4,
    marginLeft: -6,
  },
  queueAction: {
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 5,
  },
  queueActionText: {
    fontSize: 12,
    fontWeight: '600',
  },
  attachmentStrip: {
    gap: spacing.sm,
    alignItems: 'center',
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 5,
    maxWidth: 230,
  },
  chipImage: {
    width: 28,
    height: 28,
    borderRadius: 5,
  },
  chipIcon: {
    width: 28,
    height: 28,
    borderRadius: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: {
    minWidth: 0,
    flexShrink: 1,
  },
  chipName: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  chipMeta: {
    fontSize: 11,
  },
  chipRemove: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 2,
  },
  errorRow: {
    paddingHorizontal: 2,
  },
  panel: {
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  panelHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    paddingVertical: 4,
  },
  panelTitle: {
    fontSize: 11,
    fontWeight: '600',
  },
  panelScroll: {
    maxHeight: 168,
  },
  panelState: {
    paddingVertical: 10,
    alignItems: 'center',
  },
  panelEmpty: {
    paddingHorizontal: 4,
    paddingVertical: 8,
    fontSize: 12,
  },
  panelError: {
    paddingHorizontal: 4,
    paddingVertical: 8,
    fontSize: 12,
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 5,
    paddingVertical: 8,
    borderRadius: 6,
    minHeight: 36,
  },
  menuLabel: {
    fontSize: 12.5,
    fontFamily: 'monospace',
    fontWeight: '500',
    flexShrink: 0,
    maxWidth: '62%',
  },
  menuDetail: {
    fontSize: 11.5,
    flex: 1,
    minWidth: 0,
  },
  composerBox: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 6,
  },
  composerInput: {
    fontSize: 15,
    lineHeight: 20,
    padding: 0,
    margin: 0,
    textAlignVertical: 'top',
  },
  toolRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    marginTop: 6,
  },
  toolGlyph: {
    width: 34,
    height: 30,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  glyphText: {
    fontFamily: 'monospace',
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '500',
  },
  harnessChip: {
    height: 24,
    paddingHorizontal: 7,
    borderWidth: 1,
    borderRadius: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginLeft: 2,
    maxWidth: 130,
  },
  harnessChipText: {
    fontSize: 11,
    fontWeight: '500',
  },
  spacer: {
    flex: 1,
  },
  sendButton: {
    width: 34,
    height: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
