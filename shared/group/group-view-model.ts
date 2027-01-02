import { projectChatTurn, type ChatLiveLine, type ChatRow } from '@shared/chat/projection'
import { isTaskActive, stopTaskKey } from '@shared/chat/subagents'
import { EMPTY_CHAT_STATE, chatItemViewFrom, type ChatTranscriptState } from '@shared/chat/types'
import type { ChatSessionViewModel } from '@shared/chat/view-model'
import type {
  ChatBackgroundTask,
  ChatItem,
  ChatQueueItem,
  ChatQueuePause,
  ChatRequest,
  ChatTurn,
} from '@shared/client/types/chat'
import type {
  BotGroup,
  BotGroupFrozenTurn,
  BotGroupItems,
  BotGroupPendingRequestEntry,
  BotGroupPost,
  BotGroupReceipt,
  BotGroupTurn,
  BotGroupWorker,
} from '@shared/client/types/group'
import type { Harness } from '@shared/client/types/harness'
import type { Session } from '@shared/client/types/session'

/** Narrow controller surface Group docks and rows read from a seat bridge. */
export interface GroupSeatController {
  taskStop: {
    stoppingKeys: ReadonlySet<string>
    stoppingAll: boolean
    error: string | null
    dismissError: () => void
  }
  stopTask: (taskId: string) => void
  stopAllTasks: () => void
}

export interface GroupSeatView {
  memberId: string
  state: ChatTranscriptState | null
  viewModel: ChatSessionViewModel | null
  session: Session | null
  harness: Harness | null
  controller?: GroupSeatController
  error?: string | null
}

export type GroupSeatCollection =
  | ReadonlyMap<string, GroupSeatView>
  | Readonly<Record<string, GroupSeatView | undefined>>

export function seatViewFor(seats: GroupSeatCollection | undefined, memberId: string): GroupSeatView | undefined {
  if (seats === undefined) return undefined
  // Duck-type `get` instead of `instanceof Map`: test environments can supply
  // a Map from another realm.
  const map = seats as ReadonlyMap<string, GroupSeatView>
  if (typeof map.get === 'function') return map.get(memberId)
  return (seats as Readonly<Record<string, GroupSeatView | undefined>>)[memberId]
}

export type GroupTurnStatus =
  | 'queued'
  | 'paused'
  | 'starting'
  | 'working'
  | 'waiting'
  | 'compacting'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'steered'
  | 'removed_queue'
  | 'member_removed'
  | 'waiting_host'

export type GroupTurnConceptState = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled'

export interface GroupTurnProjection {
  status: GroupTurnStatus
  conceptState: GroupTurnConceptState
  rows: ChatRow[]
  liveLine: ChatLiveLine | null
  source: 'live' | 'frozen' | 'reply' | 'none'
  frozen: boolean
  frozenTruncated: boolean
  unreadable: boolean
  waitingKind: 'permission' | 'question' | null
  durationMs: number | null
  replyFallback: string | null
}

function namespaceRow(row: ChatRow, prefix: string): ChatRow {
  const id = `${prefix}:${row.id}`
  if (row.kind === 'turn-fold') {
    return {
      ...row,
      id,
      rows: row.rows.map((inner) => namespaceRow(inner as ChatRow, prefix) as typeof inner),
    }
  }
  if (row.kind === 'tools') {
    return { ...row, id, items: row.items.map((tool) => ({ ...tool, id: `${prefix}:${tool.id}` })) }
  }
  if (row.kind === 'work') {
    return {
      ...row,
      id,
      entries: row.entries.map((entry) => entry.kind === 'thought'
        ? { ...entry, thought: { ...entry.thought, id: `${prefix}:${entry.thought.id}` } }
        : { ...entry, tool: { ...entry.tool, id: `${prefix}:${entry.tool.id}` } }),
    }
  }
  return { ...row, id }
}

function namespaceRows(rows: readonly ChatRow[], prefix: string): ChatRow[] {
  return rows.map((row) => namespaceRow(row, prefix))
}

function frozenTurnState(turn: BotGroupTurn): ChatTurn {
  const fallbackId = turn.operationId || turn.hostTurnId || `group-turn:${turn.id}`
  const state = turn.status === 'failed'
    ? 'failed'
    : turn.status === 'cancelled'
      ? 'cancelled'
      : turn.status === 'completed'
        ? 'completed'
        : 'completed'
  return {
    turnId: fallbackId,
    state,
    prompt: '',
    startedAt: turn.startedAt ?? turn.createdAt,
    endedAt: turn.endedAt ?? turn.updatedAt,
    ...(turn.status === 'failed' && turn.error !== undefined ? { errorMessage: turn.error } : {}),
  }
}

function frozenStateForTurn(turn: BotGroupTurn, frozenOverride?: BotGroupFrozenTurn | null): ChatTranscriptState | null {
  const frozen = frozenOverride === undefined ? turn.frozen : frozenOverride ?? undefined
  if (frozen === undefined && turn.replyText === undefined) return null
  if (frozen === undefined || (frozen.items === undefined || frozen.items.length === 0) && frozen.turn === undefined) {
    return null
  }
  const synthetic = frozenTurnState(turn)
  const turnSnap: ChatTurn = frozen.turn === undefined
    ? synthetic
    : { ...synthetic, ...frozen.turn, prompt: frozen.turn.prompt ?? '' }
  const iso = turn.updatedAt
  const items = (frozen.items ?? []).map((item: ChatItem) => chatItemViewFrom({
    ...item,
    createdAt: item.createdAt === '' ? iso : item.createdAt,
    updatedAt: item.updatedAt === '' ? iso : item.updatedAt,
  }))
  return {
    ...EMPTY_CHAT_STATE,
    phase: 'ready',
    turns: [turnSnap],
    items,
    requests: [],
  }
}

function pendingKindForTurn(turn: BotGroupTurn, seat: GroupSeatView | undefined): 'permission' | 'question' | null {
  if (turn.pendingRequest !== undefined) {
    return turn.pendingRequest.kind === 'question' ? 'question' : 'permission'
  }
  const op = turn.operationId || turn.hostTurnId
  if (op === undefined || op === '' || seat?.state === null || seat?.state === undefined) return null
  const pending = seat.state.requests.find((request) => request.state === 'pending' && request.turnId === op)
  if (pending === undefined) return null
  return pending.kind === 'question' ? 'question' : 'permission'
}

function turnDuration(turn: BotGroupTurn, now: number): number | null {
  if (typeof turn.durationMs === 'number' && Number.isFinite(turn.durationMs) && turn.durationMs > 0) {
    return turn.durationMs
  }
  if (turn.startedAt === undefined) return null
  const start = Date.parse(turn.startedAt)
  if (!Number.isFinite(start)) return null
  const end = turn.endedAt !== undefined ? Date.parse(turn.endedAt) : now
  if (!Number.isFinite(end) || end < start) return null
  return end - start
}

function liveStateForTurn(
  state: ChatTranscriptState,
  turn: BotGroupTurn,
  operationId: string,
): ChatTranscriptState {
  if (state.turns.some((entry) => entry.turnId === operationId)) return state
  // BotWake can pre-create the host turn row, in which case the runtime does
  // not re-publish turn.started. Streaming deltas/items still arrive keyed by
  // the operation id, so synthesize the turn for the shared projector.
  const turnState = turn.status === 'waiting'
    ? 'waiting_input'
    : turn.status === 'failed'
      ? 'failed'
      : turn.status === 'cancelled'
        ? 'cancelled'
        : turn.status === 'completed'
          ? 'completed'
          : 'streaming'
  const active = turnState === 'streaming' || turnState === 'waiting_input'
  return {
    ...state,
    turns: [...state.turns, {
      turnId: operationId,
      state: turnState,
      prompt: '',
      startedAt: turn.startedAt ?? turn.createdAt,
      endedAt: active ? null : turn.endedAt ?? turn.updatedAt,
    }],
  }
}

/** Project one group turn from its live seat session state, its frozen journal
 * snapshot, or the saved reply as a last resort. */
export function projectGroupTurn(
  turn: BotGroupTurn,
  seat: GroupSeatView | undefined,
  now: number = Date.now(),
  workspaceRoot?: string,
  frozenOverride?: BotGroupFrozenTurn | null,
): GroupTurnProjection {
  const operationId = turn.operationId || turn.hostTurnId
  const prefix = `gturn:${turn.id}`
  let rows: ChatRow[] = []
  let liveLine: ChatLiveLine | null = null
  let source: GroupTurnProjection['source'] = 'none'
  let frozen = false
  let frozenTruncated = false
  let unreadable = false
  let liveProjection = null as ReturnType<typeof projectChatTurn>
  const chatOptions = {
    omitPrompt: true,
    ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
  }
  if (operationId !== undefined && operationId !== '' && seat?.state !== null && seat?.state !== undefined) {
    liveProjection = projectChatTurn(liveStateForTurn(seat.state, turn, operationId), operationId, chatOptions)
  }
  const frozenState = frozenStateForTurn(turn, frozenOverride)
  const frozenProjection = frozenState === null || operationId === undefined || operationId === ''
    ? null
    : projectChatTurn(frozenState, operationId, chatOptions)
  if (liveProjection !== null && (liveProjection.rows.length > 0 || frozenProjection === null)) {
    rows = liveProjection.rows
    liveLine = liveProjection.liveLine
    source = 'live'
  } else if (frozenProjection !== null) {
    rows = frozenProjection.rows
    liveLine = frozenProjection.liveLine
    source = 'frozen'
    frozen = true
    const frozenValue = frozenOverride === undefined ? turn.frozen : frozenOverride
    frozenTruncated = frozenValue?.truncated === true
  } else if (liveProjection !== null) {
    rows = liveProjection.rows
    liveLine = liveProjection.liveLine
    source = 'live'
  }
  const fallbackReply = (turn.replyText ?? '').trim()
  if (rows.length === 0 && fallbackReply !== '') {
    rows = [{
      kind: 'assistant',
      id: `reply:${turn.id}`,
      text: turn.replyText ?? '',
      actions: { latest: true },
    }]
    source = 'reply'
    unreadable = true
  }
  // The Group turn shell renders its own failed/stopped line + Retry action;
  // drop the shared session-level notices to avoid duplicating them.
  rows = rows.filter((row) => !(
    row.kind === 'notice' &&
    (row.id.startsWith('turn-failed:') || row.id.startsWith('turn-cancelled:'))
  ))
  rows = namespaceRows(rows, prefix)

  const pendingKind = pendingKindForTurn(turn, seat)
  const seatCompacting = operationId !== undefined && operationId !== ''
    && seat?.state?.compacting[operationId] === true
  let status: GroupTurnStatus
  if (turn.memberRemoved === true) {
    status = 'member_removed'
  } else if (turn.queueRemoved === true || turn.outcome === 'removed_queue') {
    status = 'removed_queue'
  } else if (turn.outcome === 'steered') {
    status = 'steered'
  } else {
    switch (turn.status) {
      case 'queued':
        status = turn.paused === true ? 'paused' : 'queued'
        break
      case 'waiting_host':
        status = 'waiting_host'
        break
      case 'delivering':
        status = 'starting'
        break
      case 'running':
        status = seatCompacting || liveLine?.label === 'compacting'
          ? 'compacting'
          : pendingKind !== null || liveLine?.label === 'waiting'
            ? 'waiting'
            : 'working'
        break
      case 'waiting':
        status = 'waiting'
        break
      case 'failed':
        status = 'failed'
        break
      case 'cancelled':
        status = turn.outcome === 'stopped' || turn.error === '' ? 'stopped' : 'stopped'
        break
      default:
        status = 'completed'
    }
  }
  const activeStatuses: GroupTurnStatus[] = ['working', 'waiting', 'compacting', 'starting']
  if (activeStatuses.includes(status) && !rows.some((row) => row.kind === 'turn-status')) {
    const turnId = operationId || `group:${turn.id}`
    const state = status === 'compacting' ? 'compacting' : status === 'waiting' ? 'waiting' : 'working'
    rows = [
      {
        kind: 'turn-status',
        id: `${prefix}:status`,
        turnId,
        state,
        ...(status === 'waiting' && pendingKind !== null ? { waitingKind: pendingKind } : {}),
        ...(turn.startedAt !== undefined ? { startedAt: turn.startedAt } : {}),
      },
      ...rows,
    ]
    liveLine ??= {
      turnId,
      label: state,
      ...(status === 'waiting' && pendingKind !== null ? { waitingKind: pendingKind } : {}),
      ...(turn.startedAt !== undefined ? { startedAt: turn.startedAt } : {}),
      reasoning: null,
    }
  }
  const conceptState: GroupTurnConceptState = status === 'failed'
    ? 'failed'
    : status === 'stopped' || status === 'member_removed'
      ? 'cancelled'
      : status === 'waiting' || status === 'waiting_host'
        ? status === 'waiting' ? 'waiting' : 'queued'
        : status === 'queued' || status === 'paused'
          ? 'queued'
          : status === 'working' || status === 'compacting' || status === 'starting'
            ? 'running'
            : 'completed'
  return {
    status,
    conceptState,
    rows,
    liveLine,
    source,
    frozen,
    frozenTruncated,
    unreadable,
    waitingKind: status === 'waiting' ? pendingKind : null,
    durationMs: turnDuration(turn, now),
    replyFallback: source === 'reply' ? fallbackReply : null,
  }
}

export function groupTurnIsActive(turn: BotGroupTurn): boolean {
  return turn.status === 'delivering' || turn.status === 'running' || turn.status === 'waiting'
}

export function groupTurnIsQueued(turn: BotGroupTurn): boolean {
  return turn.status === 'queued' || turn.status === 'waiting_host'
}

function postSummaryText(post: BotGroupPost): string {
  if (post.command !== undefined) {
    return post.command.instructions !== undefined && post.command.instructions !== ''
      ? `/${post.command.name} ${post.command.instructions}`
      : `/${post.command.name}`
  }
  const text = post.text.trim()
  if (text !== '') return text
  if (post.attachments.length > 0) return post.attachments.map((attachment) => attachment.name).join(', ')
  return ''
}

export interface GroupQueueItem extends ChatQueueItem {
  memberId: string
  memberName: string
  paused: boolean
}

export interface GroupQueueSeatView {
  memberId: string
  memberName: string
  items: GroupQueueItem[]
  busy: boolean
  canSteer: boolean
  canSendNow: boolean
  pause: ChatQueuePause | null
}

export interface GroupQueueView {
  seats: GroupQueueSeatView[]
  count: number
  pause: ChatQueuePause | null
}

function activeTurnList(group: BotGroup): BotGroupTurn[] {
  if (group.activeTurns !== undefined) return group.activeTurns.map((entry) => entry.turn)
  return group.posts.flatMap((post) => post.turns).filter(groupTurnIsActive)
}

interface GroupQueuedTurnEntry {
  turn: BotGroupTurn
  postSeq: number
  postSummary: string
}

function queuedTurnEntries(group: BotGroup): GroupQueuedTurnEntry[] {
  if (group.queue !== undefined) {
    return group.queue.map((entry) => ({
      turn: entry.turn,
      postSeq: entry.postSeq,
      postSummary: entry.postSummary ?? '',
    }))
  }
  const entries: GroupQueuedTurnEntry[] = []
  for (const post of [...group.posts].sort((left, right) => left.seq - right.seq)) {
    for (const turn of post.turns) {
      entries.push({ turn, postSeq: post.seq, postSummary: postSummaryText(post) })
    }
  }
  return entries
}

/** Per-seat delivery queue derived from queued group turns (paused by Stop cutoff). */
export function buildGroupQueueView(group: BotGroup, seats: GroupSeatCollection | undefined): GroupQueueView {
  const activeMembers = new Set<string>()
  const memberById = new Map(group.members.map((member) => [member.id, member]))
  for (const turn of activeTurnList(group)) {
    if (groupTurnIsActive(turn)) activeMembers.add(turn.memberId)
  }
  const buckets = new Map<string, { memberName: string; items: GroupQueueItem[]; paused: ChatQueuePause | null; busy: boolean }>()
  let position = 0
  for (const entry of queuedTurnEntries(group)) {
    const { turn, postSeq } = entry
    if (!groupTurnIsQueued(turn) || turn.queueRemoved === true || turn.outcome === 'steered') continue
    const member = memberById.get(turn.memberId)
    const seat = seatViewFor(seats, turn.memberId)
    const paused = turn.paused === true ||
      group.stopped ||
      (member?.stoppedThroughSequence !== undefined && member.stoppedThroughSequence > 0 &&
        member.stoppedThroughSequence >= postSeq)
    const busy = activeMembers.has(turn.memberId) || seat?.viewModel?.composer.busy === true
    const text = (turn.queueText ?? '').trim() || entry.postSummary.trim() || 'Image'
    const memberName = turn.memberName !== '' ? turn.memberName : member?.name ?? ''
    position += 1
    let bucket = buckets.get(turn.memberId)
    if (bucket === undefined) {
      bucket = { memberName, items: [], paused: null, busy }
      buckets.set(turn.memberId, bucket)
    }
    bucket.items.push({
      queueId: turn.id,
      position,
      text,
      author: memberName,
      memberId: turn.memberId,
      memberName,
      paused,
      createdAt: turn.createdAt,
    })
    if (paused && bucket.paused === null) {
      bucket.paused = { reason: group.stopped ? 'stopped' : 'stopped', at: turn.updatedAt }
    }
    bucket.busy = bucket.busy || busy
  }
  const out: GroupQueueSeatView[] = []
  for (const [memberId, bucket] of buckets) {
    const seat = seatViewFor(seats, memberId)
    const canSteer = bucket.busy && seat?.harness?.capabilities.chatSteer === true
    out.push({
      memberId,
      memberName: bucket.memberName,
      items: bucket.items,
      busy: bucket.busy,
      canSteer,
      canSendNow: !bucket.busy,
      pause: bucket.paused,
    })
  }
  out.sort((left, right) => (left.items[0]?.position ?? 0) - (right.items[0]?.position ?? 0))
  return {
    seats: out,
    count: out.reduce((total, seat) => total + seat.items.length, 0),
    pause: out.find((seat) => seat.pause !== null)?.pause ?? null,
  }
}

export interface GroupApprovalRequestView {
  entry: BotGroupPendingRequestEntry
  request: ChatRequest
}

export interface GroupApprovalView {
  pending: GroupApprovalRequestView[]
  receipts: BotGroupReceipt[]
}

export function buildGroupApprovalView(group: BotGroup): GroupApprovalView {
  const pending = group.pendingRequests
    .slice()
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .map((entry) => ({
      entry,
      request: {
        requestId: entry.request.requestId,
        turnId: entry.request.turnId ?? entry.turnId,
        kind: entry.request.kind,
        state: 'pending',
        payload: entry.request.payload,
        createdAt: entry.createdAt,
      } satisfies ChatRequest,
    }))
  const receipts = group.posts
    .flatMap((post) => post.receipts)
    .slice()
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  return { pending, receipts }
}

export interface GroupItemWorker {
  worker: BotGroupWorker
  memberId: string
  memberName: string
}

export interface GroupItemBackground {
  key: string
  memberId: string
  memberName: string
  task: ChatBackgroundTask
}

export interface GroupItemRecent {
  id: string
  memberId: string
  memberName: string
  title: string
  status: GroupTurnStatus
  durationMs: number | null
  endedAt: string
}

export interface GroupItemsView {
  needsYou: BotGroupPendingRequestEntry[]
  workers: GroupItemWorker[]
  background: GroupItemBackground[]
  recent: GroupItemRecent[]
}

export function buildGroupItemsView(
  group: BotGroup,
  seats: GroupSeatCollection | undefined,
  options: { memberId?: string | null; now?: number; items?: BotGroupItems } = {},
): GroupItemsView {
  const filter = options.memberId ?? null
  const now = options.now ?? Date.now()
  const memberName = new Map(group.members.map((member) => [member.id, member.name]))
  const needsYou = group.pendingRequests.filter((entry) => filter === null || entry.memberId === filter)
  const workerById = new Map<string, GroupItemWorker>()
  const items = options.items
  if (items !== undefined) {
    for (const entry of items.workers) {
      if (filter !== null && entry.memberId !== filter) continue
      workerById.set(entry.worker.id, {
        worker: entry.worker,
        memberId: entry.memberId,
        memberName: entry.memberName !== '' ? entry.memberName : memberName.get(entry.memberId) ?? '',
      })
    }
  } else {
    for (const member of group.members) {
      if (filter !== null && member.id !== filter) continue
      for (const worker of member.activeWorkers ?? []) {
        workerById.set(worker.id, { worker, memberId: member.id, memberName: member.name })
      }
    }
    for (const post of group.posts) {
      for (const turn of post.turns) {
        if (filter !== null && turn.memberId !== filter) continue
        for (const worker of turn.workers ?? []) {
          workerById.set(worker.id, {
            worker,
            memberId: turn.memberId,
            memberName: memberName.get(turn.memberId) ?? turn.memberName,
          })
        }
      }
    }
  }
  const workers = [...workerById.values()].sort((left, right) => {
    const activeDelta = Number(isTaskActiveWorker(right.worker)) - Number(isTaskActiveWorker(left.worker))
    if (activeDelta !== 0) return activeDelta
    return (right.worker.updatedAt ?? '').localeCompare(left.worker.updatedAt ?? '')
  })
  const background: GroupItemBackground[] = []
  for (const member of group.members) {
    if (filter !== null && member.id !== filter) continue
    const seat = seatViewFor(seats, member.id)
    const tasks = seat?.viewModel?.work.dockTasks ?? []
    for (const task of tasks) {
      background.push({
        key: `${member.id}:${stopTaskKey(task)}`,
        memberId: member.id,
        memberName: member.name,
        task,
      })
    }
  }
  background.sort((left, right) => Number(isTaskActive(right.task)) - Number(isTaskActive(left.task)))
  const recent: GroupItemRecent[] = []
  if (items !== undefined) {
    for (const entry of items.recent) {
      const { turn } = entry
      if (filter !== null && turn.memberId !== filter) continue
      if (turn.status === 'queued' || turn.status === 'waiting_host' || turn.status === 'delivering' ||
        turn.status === 'running' || turn.status === 'waiting') continue
      recent.push({
        id: turn.id,
        memberId: turn.memberId,
        memberName: turn.memberName !== '' ? turn.memberName : memberName.get(turn.memberId) ?? '',
        title: entry.postSummary ?? '',
        status: projectGroupTurn(turn, seatViewFor(seats, turn.memberId), now).status,
        durationMs: turnDuration(turn, now),
        endedAt: turn.endedAt ?? turn.updatedAt,
      })
    }
  } else {
    for (const post of group.posts) {
      for (const turn of post.turns) {
        if (filter !== null && turn.memberId !== filter) continue
        if (turn.status === 'queued' || turn.status === 'waiting_host' || turn.status === 'delivering' ||
          turn.status === 'running' || turn.status === 'waiting') continue
        recent.push({
          id: turn.id,
          memberId: turn.memberId,
          memberName: turn.memberName,
          title: postSummaryText(post),
          status: projectGroupTurn(turn, seatViewFor(seats, turn.memberId), now).status,
          durationMs: turnDuration(turn, now),
          endedAt: turn.endedAt ?? turn.updatedAt,
        })
      }
    }
  }
  recent.sort((left, right) => right.endedAt.localeCompare(left.endedAt))
  return { needsYou, workers, background, recent: recent.slice(0, 8) }
}

function isTaskActiveWorker(worker: BotGroupWorker): boolean {
  return worker.status === 'starting' || worker.status === 'running' || worker.status === 'waiting'
}

export type GroupStatusState = 'offline' | 'waiting' | 'working' | 'idle' | 'stopped'

export interface GroupStatusView {
  state: GroupStatusState
  workingMembers: string[]
  waitingMembers: string[]
  activeTaskCount: number
  activeTurnCount: number
}

export function buildGroupStatusView(
  group: BotGroup,
  seats: GroupSeatCollection | undefined,
): GroupStatusView {
  if (!group.hostOnline) {
    return { state: 'offline', workingMembers: [], waitingMembers: [], activeTaskCount: 0, activeTurnCount: 0 }
  }
  const workingMembers: string[] = []
  const waitingMembers: string[] = []
  let activeTaskCount = 0
  let activeTurnCount = 0
  for (const member of group.members) {
    const seat = seatViewFor(seats, member.id)
    const activity = seat?.viewModel?.session.activity.state ?? null
    const waiting = member.presence === 'needs' || activity === 'waiting'
    const memberWorking = member.presence === 'working' || activity === 'working' ||
      activity === 'starting'
    if (waiting) waitingMembers.push(member.name)
    else if (memberWorking) workingMembers.push(member.name)
    const tasks = seat?.viewModel?.work.tasks ?? []
    activeTaskCount += tasks.filter(isTaskActive).length
  }
  for (const turn of activeTurnList(group)) {
    if (turn.status === 'delivering' || turn.status === 'running' || turn.status === 'waiting') {
      activeTurnCount += 1
      if (turn.status === 'waiting') {
        const member = group.members.find((entry) => entry.id === turn.memberId)
        const name = member?.name ?? turn.memberName
        if (name !== '' && !waitingMembers.includes(name)) waitingMembers.push(name)
      }
    }
  }
  if (group.pendingRequests.length > 0) {
    for (const entry of group.pendingRequests) {
      if (!waitingMembers.includes(entry.memberName)) waitingMembers.push(entry.memberName)
    }
  }
  if (waitingMembers.length > 0) {
    return { state: 'waiting', workingMembers, waitingMembers, activeTaskCount, activeTurnCount }
  }
  if (workingMembers.length > 0 || activeTaskCount > 0 || activeTurnCount > 0) {
    return { state: 'working', workingMembers, waitingMembers, activeTaskCount, activeTurnCount }
  }
  if (group.stopped) {
    return { state: 'stopped', workingMembers, waitingMembers, activeTaskCount, activeTurnCount }
  }
  return { state: 'idle', workingMembers, waitingMembers, activeTaskCount, activeTurnCount }
}

/** Whether the room has active turns (cross-page shell aware). */
export function groupHasActiveTurns(group: Pick<BotGroup, 'posts' | 'activeTurns'>): boolean {
  if (group.activeTurns !== undefined) return group.activeTurns.length > 0
  return group.posts.some((post) => post.turns.some((turn) => (
    turn.status === 'delivering' || turn.status === 'running' || turn.status === 'waiting')))
}

export function groupStatusNote(
  status: GroupStatusView,
  translate: (key: string, vars?: Record<string, string | number>) => string,
): string {
  const parts: string[] = []
  if (status.waitingMembers.length > 0) {
    parts.push(translate('{names} need you', { names: status.waitingMembers.join(' · ') }))
  }
  if (status.workingMembers.length > 0) {
    parts.push(translate('{names} working', { names: status.workingMembers.join(' · ') }))
  }
  if (status.activeTaskCount > 0) {
    parts.push(status.activeTaskCount === 1
      ? translate('1 background task monitoring')
      : translate('{count} background tasks monitoring', { count: status.activeTaskCount }))
  }
  if (parts.length === 0) {
    if (status.state === 'idle') return translate('All members idle')
    if (status.state === 'stopped') return translate('All members stopped')
    if (status.state === 'offline') return translate('Room host is offline')
  }
  return parts.join(' · ')
}
