import type { ReactNode } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import {
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  CircleExclamationPoint,
  ListTodo,
  Paperclip,
} from 'lucide-react-native'
import { fileChangeLabel } from '@shared/chat/edit-diff'
import type {
  ChatBackgroundTaskRowData,
  ChatFoldableRow,
  ChatRow,
  ChatSubagentGroupRowData,
  ChatToolRow,
} from '@shared/chat/projection'
import { Notice, PressableScale, StatusDot } from '../components/ui'
import { useTheme } from '../theme/ThemeProvider'
import { spacing } from '../theme/tokens'
import { DiffLines } from './DiffLines'
import { formatDuration } from './format'
import { ChatMarkdown } from './Markdown'

export interface ChatRowProps {
  row: ChatRow
  expanded: ReadonlySet<string>
  onToggle: (id: string) => void
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`
}

function Disclosure({
  id,
  label,
  meta,
  icon,
  expanded,
  onToggle,
  children,
}: {
  id: string
  label: string
  meta?: string
  icon?: ReactNode
  expanded: ReadonlySet<string>
  onToggle: (id: string) => void
  children: ReactNode
}) {
  const theme = useTheme()
  const open = expanded.has(id)
  return (
    <View>
      <PressableScale
        accessibilityRole="button"
        accessibilityState={{ selected: open }}
        scaleTo={0.99}
        onPress={() => onToggle(id)}
      >
        <View style={[styles.disclosureRow, { borderColor: theme.border }]}>
          {open
            ? <ChevronDown size={15} color={theme.muted} />
            : <ChevronRight size={15} color={theme.muted} />}
          {icon ?? null}
          <Text style={[styles.disclosureLabel, { color: theme.muted }]} numberOfLines={1}>{label}</Text>
          {meta !== undefined && meta !== '' ? (
            <Text style={[styles.disclosureMeta, { color: theme.faint }]}>{meta}</Text>
          ) : null}
        </View>
      </PressableScale>
      {open ? <View style={styles.disclosureBody}>{children}</View> : null}
    </View>
  )
}

function ToolLine({
  tool,
  expanded,
  onToggle,
}: {
  tool: ChatToolRow
  expanded: ReadonlySet<string>
  onToggle: (id: string) => void
}) {
  const theme = useTheme()
  const key = `${tool.id}:output`
  const open = expanded.has(key)
  const hasOutput = tool.output !== ''
  const hasDiff = tool.diff !== ''
  const hasDetail = hasOutput || hasDiff
  const icon = tool.status === 'failed'
    ? <CircleExclamationPoint size={14} color={theme.red} />
    : tool.status === 'running'
      ? <StatusDot color={theme.orange} size={7} />
      : <Check size={14} color={theme.green} />
  const rawTarget = tool.title || tool.path || ''
  const target = tool.displayPath ?? (
    rawTarget.toLowerCase().startsWith(`${tool.name.toLowerCase()} `)
      ? rawTarget.slice(tool.name.length + 1)
      : rawTarget
  )
  const row = (
    <View style={styles.activityRow}>
      <View style={styles.activityIcon}>{icon}</View>
      <Text style={[styles.activityVerb, { color: theme.text }]} numberOfLines={1}>{tool.name}</Text>
      {target !== '' && target !== tool.name ? (
        <Text style={[styles.activityTarget, { color: theme.muted }]} numberOfLines={1}>
          {target}
        </Text>
      ) : null}
    </View>
  )
  return (
    <View>
      {hasDetail ? (
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={`${tool.name} details`}
          scaleTo={0.99}
          onPress={() => onToggle(key)}
        >
          {row}
        </PressableScale>
      ) : row}
      {open ? (
        <View style={styles.toolDetail}>
          {hasDiff ? <DiffLines value={tool.diff} /> : null}
          {hasOutput ? (
            <Text
              selectable
              style={[styles.toolOutput, { color: theme.muted, backgroundColor: theme.raised, borderColor: theme.border }]}
            >
              {truncate(tool.output, 1200)}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

function FileLine({
  row,
  expanded,
  onToggle,
}: {
  row: Extract<ChatRow, { kind: 'file' }>
  expanded: ReadonlySet<string>
  onToggle: (id: string) => void
}) {
  const theme = useTheme()
  const key = `${row.id}:diff`
  const open = expanded.has(key)
  const hasDiff = row.diff !== ''
  const oldPath = row.displayOldPath ?? row.oldPath
  const path = row.displayPath ?? row.path
  const target = oldPath !== undefined && oldPath !== ''
    ? `${oldPath} → ${path}`
    : path
  const content = (
    <View style={styles.activityRow}>
      <View style={styles.activityIcon}><Check size={14} color={theme.green} /></View>
      <Text style={[styles.activityVerb, { color: theme.text }]}>{fileChangeLabel(row.changeKind)}</Text>
      <Text style={[styles.activityTarget, { color: theme.muted }]} numberOfLines={1}>{target}</Text>
      {row.additions > 0 ? (
        <Text style={[styles.activityStat, { color: theme.green }]}>+{String(row.additions)}</Text>
      ) : null}
      {row.deletions > 0 ? (
        <Text style={[styles.activityStat, { color: theme.red }]}>−{String(row.deletions)}</Text>
      ) : null}
    </View>
  )
  return (
    <View>
      {hasDiff ? (
        <PressableScale
          accessibilityRole="button"
          accessibilityLabel={
            row.absolutePath !== undefined && row.absolutePath !== path
              ? `${path} (${row.absolutePath}) diff`
              : `${path} diff`
          }
          scaleTo={0.99}
          onPress={() => onToggle(key)}
        >
          {content}
        </PressableScale>
      ) : content}
      {open ? (
        <View style={styles.toolDetail}>
          <DiffLines value={row.diff} />
        </View>
      ) : null}
    </View>
  )
}

function ReasoningBlock({
  id,
  text,
  durationMs,
  expanded,
  onToggle,
}: {
  id: string
  text: string
  durationMs?: number
  expanded: ReadonlySet<string>
  onToggle: (id: string) => void
}) {
  const theme = useTheme()
  return (
    <Disclosure
      id={id}
      label="Thinking"
      meta={durationMs !== undefined ? formatDuration(durationMs) : undefined}
      icon={<Brain size={14} color={theme.muted} />}
      expanded={expanded}
      onToggle={onToggle}
    >
      <Text selectable style={[styles.reasoningText, { color: theme.muted }]}>{text}</Text>
    </Disclosure>
  )
}

function FoldableRowView({
  row,
  expanded,
  onToggle,
}: {
  row: ChatFoldableRow
  expanded: ReadonlySet<string>
  onToggle: (id: string) => void
}) {
  if (row.kind === 'reasoning') {
    return (
      <ReasoningBlock
        id={row.id}
        text={row.text}
        {...(row.durationMs === undefined ? {} : { durationMs: row.durationMs })}
        expanded={expanded}
        onToggle={onToggle}
      />
    )
  }
  if (row.kind === 'tools') {
    return (
      <View style={styles.activityList}>
        {row.items.map((tool) => (
          <ToolLine key={tool.id} tool={tool} expanded={expanded} onToggle={onToggle} />
        ))}
      </View>
    )
  }
  return (
    <View style={styles.activityList}>
      {row.entries.map((entry, index) => (
        entry.kind === 'thought' ? (
          <ReasoningBlock
            key={`${entry.thought.id}:${String(index)}`}
            id={entry.thought.id}
            text={entry.thought.text}
            {...(entry.thought.durationMs === undefined ? {} : { durationMs: entry.thought.durationMs })}
            expanded={expanded}
            onToggle={onToggle}
          />
        ) : (
          <ToolLine
            key={`${entry.tool.id}:${String(index)}`}
            tool={entry.tool}
            expanded={expanded}
            onToggle={onToggle}
          />
        )
      ))}
    </View>
  )
}

function SubagentGroupRow({
  row,
  expanded,
  onToggle,
}: {
  row: ChatSubagentGroupRowData
  expanded: ReadonlySet<string>
  onToggle: (id: string) => void
}) {
  const theme = useTheme()
  const working = row.agents.filter((agent) => agent.state === 'working').length
  const meta = working > 0 ? `${String(working)} working` : undefined
  return (
    <Disclosure
      id={row.id}
      label={`${String(row.agents.length)} subagent${row.agents.length === 1 ? '' : 's'}`}
      {...(meta === undefined ? {} : { meta })}
      icon={<Bot size={14} color={theme.muted} />}
      expanded={expanded}
      onToggle={onToggle}
    >
      <View style={styles.workBody}>
        {row.agents.map((agent) => (
          <View key={agent.id} style={[styles.toolRow, { borderColor: theme.border }]}>
            <View style={styles.toolHeader}>
              <StatusDot color={agent.state === 'working' ? theme.orange : theme.faint} size={6} />
              <Text style={[styles.toolName, { color: theme.text }]} numberOfLines={1}>{agent.label}</Text>
              <Text style={[styles.toolTitle, { color: theme.muted }]} numberOfLines={1}>{agent.state}</Text>
            </View>
            {agent.lastMessage !== undefined && agent.lastMessage !== '' ? (
              <Text style={[styles.reasoningText, { color: theme.muted }]} numberOfLines={4}>{agent.lastMessage}</Text>
            ) : null}
          </View>
        ))}
      </View>
    </Disclosure>
  )
}

function BackgroundTaskRow({
  row,
  expanded,
  onToggle,
}: {
  row: ChatBackgroundTaskRowData
  expanded: ReadonlySet<string>
  onToggle: (id: string) => void
}) {
  const theme = useTheme()
  return (
    <Disclosure
      id={row.id}
      label={row.task.label || 'Background task'}
      meta={row.task.state}
      icon={<ListTodo size={14} color={theme.muted} />}
      expanded={expanded}
      onToggle={onToggle}
    >
      {row.task.summary !== undefined && row.task.summary !== '' ? (
        <Text style={[styles.reasoningText, { color: theme.muted }]}>{row.task.summary}</Text>
      ) : null}
      {row.task.error !== undefined && row.task.error !== '' ? (
        <Text style={[styles.reasoningText, { color: theme.red }]}>{row.task.error}</Text>
      ) : null}
    </Disclosure>
  )
}

/** One transcript row from the shared chat projection. */
export function ChatRowView({ row, expanded, onToggle }: ChatRowProps) {
  const theme = useTheme()
  switch (row.kind) {
    case 'user': {
      const attachments = row.attachments ?? []
      return (
        <View
          style={[
            styles.userBlock,
            {
              backgroundColor: theme.raised,
              borderColor: theme.border,
              opacity: row.pending === true ? 0.64 : 1,
            },
          ]}
        >
          {row.text !== '' ? (
            <Text selectable style={[styles.userText, { color: theme.text }]}>{row.text}</Text>
          ) : null}
          {attachments.length > 0 ? (
            <View style={styles.attachmentRow}>
              {attachments.map((attachment, index) => (
                <View
                  key={`${attachment.attachmentId ?? attachment.name}:${String(index)}`}
                  style={[styles.attachmentChip, { backgroundColor: theme.panel, borderColor: theme.border }]}
                >
                  <Paperclip size={12} color={theme.muted} />
                  <Text style={[styles.attachmentName, { color: theme.muted }]} numberOfLines={1}>
                    {attachment.name}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          {row.pending === true ? (
            <Text style={[styles.pendingLabel, { color: theme.faint }]}>Sending…</Text>
          ) : null}
        </View>
      )
    }
    case 'assistant':
      return (
        <View style={styles.assistantBlock}>
          <ChatMarkdown text={row.text} />
          {row.streaming === true ? (
            <Text style={[styles.cursor, { color: theme.muted }]}>▍</Text>
          ) : null}
        </View>
      )
    case 'reasoning':
      return (
        <ReasoningBlock
          id={row.id}
          text={row.text}
          {...(row.durationMs === undefined ? {} : { durationMs: row.durationMs })}
          expanded={expanded}
          onToggle={onToggle}
        />
      )
    case 'tools':
    case 'work':
      return <FoldableRowView row={row} expanded={expanded} onToggle={onToggle} />
    case 'turn-fold':
      return (
        <View style={styles.activityList}>
          {row.rows.map((nested) => (
            <FoldableRowView key={nested.id} row={nested} expanded={expanded} onToggle={onToggle} />
          ))}
        </View>
      )
    case 'file':
      return <FileLine row={row} expanded={expanded} onToggle={onToggle} />
    case 'plan':
      return (
        <View style={[styles.planCard, { borderColor: theme.border, backgroundColor: theme.panel }]}>
          <View style={styles.planHeader}>
            <ListTodo size={15} color={theme.muted} />
            <Text style={[styles.planTitle, { color: theme.text }]}>{row.text || 'Plan'}</Text>
          </View>
          {row.steps.map((step, index) => (
            <View key={`${String(index)}:${step}`} style={styles.planStep}>
              <Text style={[styles.planIndex, { color: theme.faint }]}>{index + 1}.</Text>
              <Text style={[styles.planStepText, { color: theme.text }]}>{step}</Text>
            </View>
          ))}
        </View>
      )
    case 'notice':
      return (
        <Notice
          tone={row.level === 'error' ? 'error' : row.level === 'warning' ? 'warning' : 'info'}
          message={row.message !== undefined && row.message !== ''
            ? `${row.title} — ${row.message}`
            : row.title}
        />
      )
    case 'receipt':
      return (
        <View style={[styles.receiptRow, { borderColor: theme.border }]}>
          <Check size={14} color={theme.green} />
          <Text style={[styles.receiptTitle, { color: theme.muted }]} numberOfLines={1}>{row.title}</Text>
          <Text style={[styles.receiptAnswer, { color: theme.text }]} numberOfLines={2}>{row.answer}</Text>
        </View>
      )
    case 'subagent-group':
      return <SubagentGroupRow row={row} expanded={expanded} onToggle={onToggle} />
    case 'background-task':
      return <BackgroundTaskRow row={row} expanded={expanded} onToggle={onToggle} />
    default:
      return null
  }
}

const styles = StyleSheet.create({
  userBlock: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  userText: {
    fontSize: 15,
    lineHeight: 22,
  },
  attachmentRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  attachmentChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 4,
    maxWidth: 220,
  },
  attachmentName: {
    fontSize: 12,
    flexShrink: 1,
  },
  pendingLabel: {
    fontSize: 11.5,
  },
  assistantBlock: {
    gap: 2,
  },
  cursor: {
    fontSize: 14,
    lineHeight: 16,
  },
  disclosureRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
    minHeight: 34,
  },
  disclosureLabel: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    fontWeight: '500',
  },
  disclosureMeta: {
    fontSize: 11.5,
    fontFamily: 'monospace',
  },
  disclosureBody: {
    paddingTop: spacing.sm,
    paddingLeft: 21,
    paddingBottom: spacing.xs,
    gap: spacing.sm,
  },
  activityList: {
    gap: 1,
  },
  activityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingVertical: 5,
    minHeight: 30,
  },
  activityIcon: {
    width: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  activityVerb: {
    fontSize: 12.5,
    fontWeight: '500',
    flexShrink: 0,
  },
  activityTarget: {
    flex: 1,
    minWidth: 0,
    fontFamily: 'monospace',
    fontSize: 12,
  },
  activityStat: {
    fontFamily: 'monospace',
    fontSize: 11.5,
    flexShrink: 0,
  },
  toolList: {
    gap: spacing.sm,
  },
  workBody: {
    gap: spacing.sm,
  },
  toolRow: {
    gap: 4,
    borderLeftWidth: 1,
    paddingLeft: spacing.sm,
  },
  toolHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  toolName: {
    fontSize: 12.5,
    fontWeight: '600',
    fontFamily: 'monospace',
  },
  toolTitle: {
    fontSize: 12.5,
    flexShrink: 1,
  },
  toolPath: {
    fontSize: 11.5,
    fontFamily: 'monospace',
  },
  toolDetail: {
    gap: 4,
    marginTop: 2,
  },
  toolOutput: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 6,
    fontSize: 11.5,
    lineHeight: 17,
    fontFamily: 'monospace',
  },
  reasoningText: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  planCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: spacing.md,
    gap: 8,
  },
  planHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  planTitle: {
    fontSize: 14,
    fontWeight: '600',
    flex: 1,
  },
  planStep: {
    flexDirection: 'row',
    gap: 7,
    paddingLeft: 2,
  },
  planIndex: {
    fontSize: 13,
    fontFamily: 'monospace',
    width: 18,
  },
  planStepText: {
    flex: 1,
    fontSize: 13.5,
    lineHeight: 19,
  },
  receiptRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  receiptTitle: {
    fontSize: 12.5,
    flexShrink: 1,
  },
  receiptAnswer: {
    fontSize: 12.5,
    fontWeight: '500',
    marginLeft: 'auto',
    flexShrink: 1,
    textAlign: 'right',
  },
})
