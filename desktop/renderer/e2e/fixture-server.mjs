import { createServer } from 'node:http'
import { createHash } from 'node:crypto'

const PORT = Number(process.env.E2E_FIXTURE_PORT ?? '8891')
const HOST = '127.0.0.1'
const now = () => new Date().toISOString()
let seq = 0
let ordinal = 100
let turnCounter = 0

function baseSession(id = 'ses_e2e') {
  return {
    id, worktreeId: 'wt_e2e', title: 'E2E chat', kind: 'chat', harness: 'codex',
    providerId: '', permissionMode: 'full-access', state: 'live',
    exitCode: null, exitRequested: false, error: null, resumeAvailable: true,
    createdAt: now(), updatedAt: now(),
  }
}

const REVIEW_PATCH = [
  'diff --git a/src/auth/session.ts b/src/auth/session.ts',
  '--- a/src/auth/session.ts',
  '+++ b/src/auth/session.ts',
  '@@ -1,3 +1,5 @@',
  ' export async function refreshSession(session: Session) {',
  '+  const pending = refreshInFlight.get(session.refreshToken)',
  '+  if (pending !== undefined) return pending',
  '   const now = Date.now()',
  ' }',
  '',
].join('\n')

let state = freshState()

const BOT_WORKSPACE_ROOT = '/home/e2e/.icode/bots'

function makeBotSession(id, bot, home, sessionState, title, activityState = 'idle') {
  return {
    id, worktreeId: '', botId: bot.id, botHome: home, archived: false,
    title, kind: 'chat', harness: bot.harness,
    providerId: '', permissionMode: bot.permissionMode, state: sessionState,
    exitCode: null, exitRequested: sessionState === 'exited', error: null, resumeAvailable: true,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: now(),
    activity: {
      state: sessionState === 'live' ? activityState : 'unknown',
      toolName: null, unread: false, outcome: null, since: 1767225600000, source: 'hook',
      prompt: null, message: null,
      attentionKind: sessionState === 'live' && activityState === 'waiting' ? 'permission' : null,
      subagents: [],
    },
  }
}

function makeBot(id, name, role, shape, color, permissionMode, avatar = {}) {
  const bot = {
    id, name, role, avatarShape: shape, avatarColor: color, harness: 'claude', providerId: '',
    permissionMode, model: '', instructions: '',
    workspacePath: `${BOT_WORKSPACE_ROOT}/${id}`, workspaceManaged: true,
    coordinatorApprovals: false,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
  // Seeded fixtures stay legacy-only (no avatarSprite/avatarAccent) so the
  // client's deterministic fallback is exercised; created/updated bots store
  // Prompt Sprite fields like the real host.
  if (typeof avatar.avatarSprite === 'string' && avatar.avatarSprite !== '') {
    bot.avatarSprite = avatar.avatarSprite
    bot.avatarAccent = typeof avatar.avatarAccent === 'string' && avatar.avatarAccent !== ''
      ? avatar.avatarAccent
      : ''
  }
  return bot
}

function freshBotState() {
  const nova = makeBot('bot_nova', 'Nova', 'Chief of Staff', 'orb', 'ink', 'ask')
  const patch = makeBot('bot_patch', 'Patch', 'Maintainer', 'hex', 'cobalt', 'accept-edits')
  const forge = makeBot('bot_forge', 'Forge', 'Builder', 'squircle', 'amber', 'full-access')
  const novaHome = makeBotSession('ses_bot_nova_home', nova, true, 'live', 'Nova')
  const patchHome = makeBotSession('ses_bot_patch_home', patch, true, 'live', 'Patch')
  const forgeHome = makeBotSession('ses_bot_forge_home', forge, true, 'exited', 'Forge')
  return {
    host: {
      id: 'hst_e2e', name: 'E2E Desktop', online: true, platform: 'linux', arch: 'amd64',
      version: 'test', revoked: false, lastSeenAt: now(),
    },
    bots: [nova, patch, forge],
    extraHosts: {},
    chatsByBot: {
      bot_nova: [novaHome],
      bot_patch: [patchHome],
      bot_forge: [forgeHome],
    },
    sessions: [novaHome, patchHome, forgeHome],
    workersByBot: {},
    histories: {},
    botFiles: {
      bot_nova: {
        '': [
          { name: 'notes', path: 'notes', kind: 'directory' },
          { name: 'plan.md', path: 'plan.md', kind: 'file', size: 8 },
        ],
        notes: [
          { name: 'audit-pagination-rollout.md', path: 'notes/audit-pagination-rollout.md', kind: 'file', size: 36 },
          { name: 'checklist.md', path: 'notes/checklist.md', kind: 'file', size: 14 },
        ],
      },
    },
    botFileContents: {
      bot_nova: {
        'plan.md': { content: '# Plan\n', etag: 'etag-plan' },
        'notes/audit-pagination-rollout.md': {
          content: '# Rollout\n\nSee [checklist](checklist.md).\n', etag: 'etag-rollout',
        },
        'notes/checklist.md': { content: '# Checklist\n\n- docs\n', etag: 'etag-checklist' },
      },
    },
    lastWorkerRespond: null,
    lastWorkerCleanup: null,
    botAudit: [],
    workbenchLayout: freshWorkbenchLayout(),
    seq: 0,
  }
}

function freshWorkbenchLayout(override = null) {
  const base = {
    layout: { version: 1, folders: [], root: [] },
    revision: 0,
    appliedOps: [],
    folderSeq: 0,
  }
  if (override === null || typeof override !== 'object') return base
  if (override.layout !== undefined) base.layout = override.layout
  if (typeof override.revision === 'number') base.revision = override.revision
  if (Array.isArray(override.appliedOps)) base.appliedOps = [...override.appliedOps]
  return base
}

let botState = freshBotState()

const GROUP_T0 = '2026-01-01T00:00:00.000Z'

function syncBotIdentityToGroups(bot) {
  if (groupState === null || botState.host?.id === undefined) return
  for (const group of groupState.groups ?? []) {
    for (const member of group.members ?? []) {
      if (member.botHostId !== botState.host.id || member.botId !== bot.id) continue
      member.name = bot.name
      member.role = bot.role
      member.avatarShape = bot.avatarShape
      member.avatarColor = bot.avatarColor
      if (bot.avatarSprite !== undefined) member.avatarSprite = bot.avatarSprite
      if (bot.avatarAccent !== undefined) member.avatarAccent = bot.avatarAccent
      for (const post of group.posts ?? []) {
        for (const turn of post.turns ?? []) {
          if (turn.memberId !== member.id) continue
          turn.memberName = bot.name
          turn.memberRole = bot.role
          turn.avatarShape = bot.avatarShape
          turn.avatarColor = bot.avatarColor
          if (bot.avatarSprite !== undefined) turn.avatarSprite = bot.avatarSprite
          if (bot.avatarAccent !== undefined) turn.avatarAccent = bot.avatarAccent
        }
      }
    }
  }
}

function groupMember(id, bot, hostId, hostName, extra = {}) {
  return {
    id,
    botHostId: hostId,
    botId: bot.id,
    name: bot.name,
    role: bot.role,
    avatarShape: bot.avatarShape,
    avatarColor: bot.avatarColor,
    ...(bot.avatarSprite ? { avatarSprite: bot.avatarSprite, avatarAccent: bot.avatarAccent } : {}),
    hostName,
    hostOnline: true,
    presence: 'idle',
    joinedAt: GROUP_T0,
    ...extra,
  }
}

function normalizeGroupReplyMode(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const kind = String(raw.kind ?? '').trim()
  if (kind === 'all') return { kind: 'all' }
  if (kind === 'mentions') return { kind: 'mentions' }
  if (kind === 'bot') return { kind: 'bot', botId: String(raw.botId ?? '').trim() }
  return null
}

function groupTurn(id, postId, groupId, member, extra = {}) {
  return {
    id,
    postId,
    groupId,
    memberId: member.id,
    memberName: member.name,
    memberRole: member.role,
    avatarShape: member.avatarShape,
    avatarColor: member.avatarColor,
    ...(member.avatarSprite ? { avatarSprite: member.avatarSprite, avatarAccent: member.avatarAccent } : {}),
    depth: 0,
    attempt: 1,
    status: 'completed',
    triggerKind: 'mention',
    createdAt: GROUP_T0,
    startedAt: GROUP_T0,
    endedAt: GROUP_T0,
    updatedAt: GROUP_T0,
    ...extra,
  }
}

function freshGroupState() {
  const localHost = botState.host
  const bots = botState.bots
  const novaBot = bots.find((entry) => entry.id === 'bot_nova') ?? makeBot('bot_nova', 'Nova', 'Chief of Staff', 'orb', 'ink', 'ask')
  const patchBot = bots.find((entry) => entry.id === 'bot_patch') ?? makeBot('bot_patch', 'Patch', 'Maintainer', 'hex', 'cobalt', 'accept-edits')
  const forgeBot = bots.find((entry) => entry.id === 'bot_forge') ?? makeBot('bot_forge', 'Forge', 'Builder', 'squircle', 'amber', 'full-access')
  const scribeBot = makeBot('bot_scribe', 'Scribe', 'Writer', 'drop', 'teal', 'ask')
  const members = [
    groupMember('gmem_nova', novaBot, localHost.id, localHost.name),
    groupMember('gmem_patch', patchBot, localHost.id, localHost.name),
    groupMember('gmem_forge', forgeBot, localHost.id, localHost.name),
    groupMember('gmem_scribe', scribeBot, 'hst_remote', 'Studio Mac'),
  ]
  const groupId = 'grp_release'
  const nova = members[0]
  const patch = members[1]
  const postText = '@Nova draft the release plan and get it reviewed.'
  const post = {
    id: 'gpost_1',
    groupId,
    seq: 1,
    text: postText,
    unasked: false,
    attachments: [],
    createdAt: GROUP_T0,
    turns: [
      groupTurn('gturn_1', 'gpost_1', groupId, nova, {
        replyText: 'I drafted [notes/plan.md](notes/plan.md). @Patch can you check [checklist](notes/checklist.md)?',
        endedAt: '2026-01-01T00:00:12.000Z',
        updatedAt: '2026-01-01T00:00:12.000Z',
      }),
      groupTurn('gturn_2', 'gpost_1', groupId, patch, {
        parentTurnId: 'gturn_1',
        parentMemberName: 'Nova',
        handoff: true,
        depth: 1,
        triggerKind: 'handoff',
        replyText: 'Checked [checklist](notes/checklist.md) — ready to ship.',
        startedAt: '2026-01-01T00:00:13.000Z',
        endedAt: '2026-01-01T00:00:18.000Z',
        updatedAt: '2026-01-01T00:00:18.000Z',
      }),
    ],
    receipts: [],
  }
  const group = {
    id: groupId,
    name: 'Release room',
    hostId: localHost.id,
    hostName: localHost.name,
    hostOnline: true,
    folder: 'group-release-room',
    workspacePath: `/home/e2e/.icode/host/${localHost.id}/bots/group-release-room`,
    stopped: false,
    replyMode: { kind: 'bot', botId: 'bot_nova' },
    localMemberCount: 3,
    createdAt: GROUP_T0,
    updatedAt: '2026-01-01T00:00:18.000Z',
    members,
    posts: [post],
    pendingRequests: [],
    files: [
      { groupId, memberId: 'gmem_nova', memberName: 'Nova', workspaceKind: 'group', hostId: localHost.id, botId: 'bot_nova', path: 'notes/plan.md', change: 'created', updatedAt: '2026-01-01T00:00:12.000Z' },
      { groupId, memberId: 'gmem_nova', memberName: 'Nova', workspaceKind: 'group', hostId: localHost.id, botId: 'bot_nova', path: 'notes/checklist.md', change: 'created', updatedAt: '2026-01-01T00:00:12.000Z' },
      { groupId, memberId: 'gmem_patch', memberName: 'Patch', workspaceKind: 'group', hostId: localHost.id, botId: 'bot_patch', path: 'README.md', change: 'modified', updatedAt: '2026-01-01T00:00:18.000Z' },
      { groupId, memberId: 'gmem_scribe', memberName: 'Scribe', workspaceKind: 'bot', hostId: 'hst_remote', botId: 'bot_scribe', path: 'drafts/outline.md', change: 'created', updatedAt: '2026-01-01T00:00:10.000Z' },
    ],
  }
  return {
    groups: [group],
    files: {
      [groupId]: {
        '': [
          { name: 'notes', path: 'notes', kind: 'directory' },
          { name: 'README.md', path: 'README.md', kind: 'file', size: 42 },
        ],
        notes: [
          { name: 'checklist.md', path: 'notes/checklist.md', kind: 'file', size: 30 },
          { name: 'plan.md', path: 'notes/plan.md', kind: 'file', size: 86 },
        ],
      },
    },
    fileContents: {
      [groupId]: {
        'README.md': { content: '# Release room\n\nShared workspace for the release.\n', etag: 'etag-group-readme' },
        'notes/checklist.md': { content: '# Checklist\n\n- Build\n- Tag\n', etag: 'etag-group-checklist' },
        'notes/plan.md': {
          content: '# Release plan\n\nSee [checklist](checklist.md) and [outline](../drafts/outline.md).\n\n[escape](../../../etc/passwd)\n',
          etag: 'etag-group-plan',
        },
      },
    },
    memberFiles: {
      [groupId]: {
        gmem_scribe: {
          '': [{ name: 'drafts', path: 'drafts', kind: 'directory' }],
          drafts: [{ name: 'outline.md', path: 'drafts/outline.md', kind: 'file', size: 29 }],
        },
      },
    },
    memberFileContents: {
      [groupId]: {
        gmem_scribe: {
          'drafts/outline.md': { content: '# Outline\n\nDraft copy for the release notes.\n', etag: 'etag-scribe-outline' },
        },
      },
    },
    seq: 1,
    turnSeq: 2,
    requestSeq: 0,
    receiptSeq: 0,
    wsTickets: new Set(),
    wsClients: new Set(),
    hostClients: new Set(),
    stagedAttachments: { [groupId]: [] },
    attachmentFiles: { [groupId]: {} },
    attachmentSeq: 0,
  }
}

const GROUP_IMAGE_EXTENSIONS = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
])

function normalizeGroupMime(value) {
  return String(value ?? '').split(';')[0].trim().toLowerCase()
}

function groupImageBytesMatch(mime, data) {
  switch (mime) {
    case 'image/png':
      return data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
        && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a
    case 'image/jpeg':
      return data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff
    case 'image/gif': {
      if (data.length < 6) return false
      const header = data.subarray(0, 6).toString('ascii')
      return header === 'GIF87a' || header === 'GIF89a'
    }
    case 'image/webp':
      return data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF'
        && data.subarray(8, 12).toString('ascii') === 'WEBP'
    default:
      return false
  }
}

function safeGroupAttachmentName(name, mime) {
  let base = String(name ?? '').trim().split(/[\\/]/u).pop() ?? 'image'
  if (base === '' || base === '.' || base === '..') base = 'image'
  base = Array.from(base)
    .map((char) => (/[A-Za-z0-9._-]/u.test(char) ? char : '_'))
    .join('')
    .slice(0, 96)
  if (base === '' || base === '.' || base === '..') base = 'image'
  const ext = GROUP_IMAGE_EXTENSIONS.get(mime) ?? ''
  if (ext !== '') {
    const lower = base.toLowerCase()
    const matches = ext === '.jpg'
      ? lower.endsWith('.jpg') || lower.endsWith('.jpeg')
      : lower.endsWith(ext)
    if (!matches) base = `${base.slice(0, 96 - ext.length)}${ext}`
  }
  return base
}

function newGroupAttachmentId() {
  groupState.attachmentSeq += 1
  return `gatt_${String(groupState.attachmentSeq).padStart(24, '0')}`
}

let groupState = null

function groupById(groupId) {
  return groupState?.groups.find((entry) => entry.id === groupId) ?? null
}

function syncGroup(group) {
  if (group === null) return
  if (group.replyMode === undefined || group.replyMode === null) {
    group.replyMode = { kind: 'mentions' }
  }
  const pending = []
  for (const post of group.posts ?? []) {
    for (const turn of post.turns ?? []) {
      if (turn.pendingRequest !== undefined && turn.status === 'waiting') {
        const member = (group.members ?? []).find((entry) => entry.id === turn.memberId)
        pending.push({
          turnId: turn.id,
          postId: post.id,
          memberId: turn.memberId,
          memberName: turn.memberName,
          ...(member?.sessionId === undefined ? {} : { sessionId: member.sessionId }),
          request: turn.pendingRequest,
          createdAt: turn.updatedAt ?? turn.createdAt,
        })
      }
    }
  }
  group.pendingRequests = pending
  for (const member of group.members ?? []) {
    if (!member.hostOnline) {
      member.presence = 'offline'
    } else if (pending.some((entry) => entry.memberId === member.id)) {
      member.presence = 'needs'
    } else if ((group.posts ?? []).some((post) => post.turns.some((turn) =>
      turn.memberId === member.id && ['delivering', 'running'].includes(turn.status)))) {
      member.presence = 'working'
    } else {
      member.presence = 'idle'
    }
  }
  group.localMemberCount = (group.members ?? []).filter((member) => member.botHostId === group.hostId).length
}

function groupSummary(group) {
  syncGroup(group)
  return {
    id: group.id,
    name: group.name,
    hostId: group.hostId,
    hostName: group.hostName,
    hostOnline: group.hostOnline,
    folder: group.folder,
    workspacePath: group.workspacePath,
    stopped: group.stopped,
    replyMode: group.replyMode,
    localMemberCount: group.localMemberCount,
    members: group.members,
    workingCount: group.members.filter((member) => member.presence === 'working').length,
    needsYouCount: group.members.filter((member) => member.presence === 'needs').length,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
  }
}

const GROUP_PAGE_LIMIT = 40
const GROUP_PAGE_BUDGET = 1 << 20

function groupPostSummaryText(post) {
  let summary = ''
  if (post.command !== undefined && post.command !== null) {
    const instructions = String(post.command.instructions ?? '').trim()
    summary = instructions === '' ? `/${post.command.name}` : `/${post.command.name} ${instructions}`
  } else {
    const text = String(post.text ?? '').trim()
    summary = text !== '' ? text : (post.attachments ?? []).map((attachment) => attachment.name).join(', ')
  }
  return summary.length > 200 ? `${summary.slice(0, 200)}…` : summary
}

function hashGroupText(value) {
  let hash = 0
  for (let index = 0; index < value.length; index += 1) {
    hash = (Math.imul(hash, 31) + value.charCodeAt(index)) | 0
  }
  return hash >>> 0
}

function groupTranscriptVersion(group) {
  let latestSeq = 0
  let turnCount = 0
  const parts = []
  for (const post of group.posts ?? []) {
    latestSeq = Math.max(latestSeq, Number(post.seq) || 0)
    for (const turn of post.turns ?? []) {
      turnCount += 1
      parts.push(turn.id, turn.status ?? '', turn.replyText ?? '', turn.error ?? '', turn.queueText ?? '',
        turn.updatedAt ?? '', turn.queueRemoved === true ? '1' : '0',
        ...(turn.workers ?? []).map((worker) => `${worker.id}:${worker.status}:${worker.updatedAt ?? ''}`))
    }
  }
  return `${latestSeq}:${(group.posts ?? []).length}:${turnCount}:${hashGroupText(parts.join('|'))}`
}

function stripFrozenTurn(turn) {
  const { frozen: _frozen, ...rest } = turn
  return rest
}

function stripFrozenPost(post) {
  return {
    ...post,
    attachments: post.attachments ?? [],
    receipts: post.receipts ?? [],
    turns: (post.turns ?? []).map(stripFrozenTurn),
  }
}

function groupPage(group, options = {}) {
  syncGroup(group)
  const { shellOnly = false, beforeSequence = 0, limit = GROUP_PAGE_LIMIT } = options
  const activeTurns = []
  const queue = []
  const pendingRequests = group.pendingRequests ?? []
  for (const post of group.posts ?? []) {
    const summary = groupPostSummaryText(post)
    for (const turn of post.turns ?? []) {
      if (['delivering', 'running', 'waiting'].includes(turn.status)) {
        activeTurns.push({ turn: stripFrozenTurn(turn), postSeq: post.seq })
      }
      if (['queued', 'waiting_host'].includes(turn.status)) {
        queue.push({ turn: stripFrozenTurn(turn), postSeq: post.seq, postSummary: summary })
      }
    }
  }
  let posts = []
  let hasEarlier = false
  let pageBeforeSequence
  if (!shellOnly) {
    const capped = Math.max(1, Math.min(Number(limit) || GROUP_PAGE_LIMIT, GROUP_PAGE_LIMIT))
    const eligible = (group.posts ?? [])
      .filter((post) => beforeSequence <= 0 || post.seq < beforeSequence)
      .sort((left, right) => left.seq - right.seq)
    const selected = eligible.slice(-capped).map(stripFrozenPost)
    // Keep the newest post even when one post alone exceeds the budget.
    let start = selected.length
    let bytes = 2
    let count = 0
    for (let index = selected.length - 1; index >= 0; index -= 1) {
      let size = Buffer.byteLength(JSON.stringify(selected[index]))
      if (count > 0) size += 1
      if (count > 0 && bytes + size > GROUP_PAGE_BUDGET) break
      bytes += size
      count += 1
      start = index
    }
    posts = selected.slice(start)
    const firstSeq = posts[0]?.seq
    hasEarlier = firstSeq !== undefined && (group.posts ?? []).some((post) => post.seq < firstSeq)
    pageBeforeSequence = firstSeq
  }
  return {
    id: group.id,
    name: group.name,
    hostId: group.hostId,
    hostName: group.hostName,
    hostOnline: group.hostOnline,
    folder: group.folder,
    workspacePath: group.workspacePath,
    stopped: group.stopped,
    replyMode: group.replyMode,
    revision: group.revision ?? 1,
    localMemberCount: group.localMemberCount,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
    members: group.members ?? [],
    posts,
    hasEarlier,
    ...(pageBeforeSequence === undefined ? {} : { beforeSequence: pageBeforeSequence }),
    pendingRequests,
    queue,
    activeTurns,
    transcriptVersion: groupTranscriptVersion(group),
    latestPostSeq: Math.max(0, ...(group.posts ?? []).map((post) => Number(post.seq) || 0)),
  }
}

function groupTranscriptPage(group, beforeSequence = 0, limit = GROUP_PAGE_LIMIT) {
  const page = groupPage(group, { beforeSequence, limit })
  return {
    posts: page.posts,
    hasEarlier: page.hasEarlier,
    ...(page.beforeSequence === undefined ? {} : { beforeSequence: page.beforeSequence }),
  }
}

function groupTurnRows(group, turnId) {
  for (const post of group.posts ?? []) {
    for (const turn of post.turns ?? []) {
      if (turn.id === turnId) {
        return { turnId, frozen: turn.frozen ?? null }
      }
    }
  }
  return null
}

function groupItems(group, memberId = '') {
  syncGroup(group)
  const workerById = new Map()
  for (const member of group.members ?? []) {
    for (const worker of member.activeWorkers ?? []) {
      workerById.set(worker.id, { worker, memberId: member.id, memberName: member.name })
    }
  }
  for (const post of group.posts ?? []) {
    for (const turn of post.turns ?? []) {
      for (const worker of turn.workers ?? []) {
        workerById.set(worker.id, { worker, memberId: turn.memberId, memberName: turn.memberName })
      }
    }
  }
  const workers = [...workerById.values()].sort((left, right) => {
    const active = (worker) => ['starting', 'running', 'waiting'].includes(worker.status) ? 0 : 1
    const delta = active(left.worker) - active(right.worker)
    if (delta !== 0) return delta
    return String(right.worker.updatedAt ?? '').localeCompare(String(left.worker.updatedAt ?? ''))
  })
  const recent = []
  for (const post of group.posts ?? []) {
    for (const turn of post.turns ?? []) {
      if (!['completed', 'failed', 'cancelled'].includes(turn.status)) continue
      if (memberId !== '' && turn.memberId !== memberId) continue
      recent.push({
        turn: stripFrozenTurn(turn),
        postSummary: groupPostSummaryText(post),
        endedAt: turn.endedAt ?? turn.updatedAt,
      })
    }
  }
  recent.sort((left, right) => String(right.endedAt ?? '').localeCompare(String(left.endedAt ?? '')))
  return {
    workers: workers.slice(0, 100),
    recent: recent.slice(0, 8).map(({ endedAt: _endedAt, ...rest }) => rest),
    ...(workers.length > 100 ? { workersTruncated: true } : {}),
  }
}

function wsEncodeFrame(text, opcode = 0x1) {
  const payload = Buffer.from(text)
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), payload])
  }
  if (payload.length < 65536) {
    const header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 126
    header.writeUInt16BE(payload.length, 2)
    return Buffer.concat([header, payload])
  }
  const header = Buffer.alloc(10)
  header[0] = 0x80 | opcode
  header[1] = 127
  header.writeBigUInt64BE(BigInt(payload.length), 2)
  return Buffer.concat([header, payload])
}

function broadcastHostEvent(_hostId, event) {
  if (groupState === null) return
  const data = JSON.stringify({ type: 'event', event: 'host.event', payload: event })
  for (const client of [...groupState.hostClients]) {
    try {
      client.socket.write(wsEncodeFrame(data))
    } catch {
      groupState.hostClients.delete(client)
    }
  }
}

function broadcastGroupEvent(frame) {
  if (groupState === null) return
  const data = JSON.stringify(frame)
  for (const client of [...groupState.wsClients]) {
    try {
      client.write(wsEncodeFrame(data))
    } catch {
      groupState.wsClients.delete(client)
    }
  }
}

function publishGroupChange(groupId) {
  broadcastGroupEvent({ type: 'group.changed', groupId })
  broadcastGroupEvent({ type: 'groups.changed' })
}

function publishGroupsChanged() {
  broadcastGroupEvent({ type: 'groups.changed' })
}

function closeGroupSockets() {
  if (groupState === null) return
  for (const client of [...groupState.wsClients]) {
    try {
      client.write(wsEncodeFrame('', 0x8))
      client.end()
    } catch {
      // The socket is already gone.
    }
  }
  groupState.wsClients.clear()
  for (const client of [...groupState.hostClients]) {
    try {
      client.socket.write(wsEncodeFrame('', 0x8))
      client.socket.end()
    } catch {
      // The socket is already gone.
    }
  }
  groupState.hostClients.clear()
}

function replaceGroupState(override = {}) {
  closeGroupSockets()
  groupState = freshGroupState()
  if (Array.isArray(override.groups)) {
    groupState.groups = override.groups
    for (const group of groupState.groups) {
      for (const post of group.posts ?? []) {
        groupState.seq = Math.max(groupState.seq, post.seq ?? 0)
        for (const turn of post.turns ?? []) {
          const match = /^gturn_(\d+)$/.exec(turn.id ?? '')
          if (match !== null) groupState.turnSeq = Math.max(groupState.turnSeq, Number(match[1]))
          const reqMatch = /^req_(?:perm|question)_(\d+)$/.exec(turn.pendingRequest?.requestId ?? '')
          if (reqMatch !== null) groupState.requestSeq = Math.max(groupState.requestSeq, Number(reqMatch[1]))
        }
      }
      syncGroup(group)
    }
  }
  if (override.groupFiles !== undefined) groupState.files = override.groupFiles
  if (override.groupFileContents !== undefined) groupState.fileContents = override.groupFileContents
  if (override.groupMemberFiles !== undefined) groupState.memberFiles = override.groupMemberFiles
  if (override.groupMemberFileContents !== undefined) groupState.memberFileContents = override.groupMemberFileContents
}

function slugifyGroupName(value) {
  const slug = String(value ?? '').trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/g, '')
  return slug === '' ? 'room' : slug
}

function groupPostTargets(group, text) {
  const masked = text
    .replace(/```[\s\S]*?```/g, (match) => ' '.repeat(match.length))
    .replace(/`[^`]*`/g, (match) => ' '.repeat(match.length))
  if (/(^|[^A-Za-z0-9_])@everyone(?![A-Za-z0-9_])/i.test(masked)) {
    return { targets: [...group.members], triggerKind: 'everyone' }
  }
  const sorted = [...group.members].sort((left, right) => right.name.length - left.name.length)
  const chosen = []
  for (const member of sorted) {
    const escaped = member.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`(^|[^A-Za-z0-9_])@${escaped}(?![A-Za-z0-9_])`, 'i')
    if (pattern.test(masked)) chosen.push(member)
  }
  if (chosen.length > 0) {
    return {
      targets: group.members.filter((member) => chosen.includes(member)),
      triggerKind: 'mention',
    }
  }
  const mode = group.replyMode ?? { kind: 'mentions' }
  if (mode.kind === 'all') {
    return { targets: [...group.members], triggerKind: 'all' }
  }
  if (mode.kind === 'bot') {
    const target = group.members.find((member) => member.botId === mode.botId)
    return { targets: target ? [target] : [], triggerKind: 'default_replier' }
  }
  return { targets: [], triggerKind: 'mention' }
}

function groupReplyText(group, member, text) {
  if (member.botId === 'bot_nova') {
    return `Plan updated for “${text.trim()}”. See [notes/plan.md](notes/plan.md).`
  }
  if (member.botId === 'bot_patch') {
    return 'Reviewed the change — looks good to me.'
  }
  if (member.botId === 'bot_scribe') {
    return 'Outlined the notes in [drafts/outline.md](drafts/outline.md).'
  }
  return `Done: ${text.trim()}`
}

function newGroupTurnId() {
  groupState.turnSeq += 1
  return `gturn_${groupState.turnSeq}`
}

function appendGroupTurn(group, post, member, extra = {}) {
  const id = newGroupTurnId()
  const stamp = now()
  const turn = groupTurn(id, post.id, group.id, member, {
    triggerKind: 'mention',
    startedAt: stamp,
    endedAt: stamp,
    updatedAt: stamp,
    ...extra,
  })
  if (extra.createdAt === undefined) turn.createdAt = stamp
  post.turns.push(turn)
  return turn
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function parseFixtureCompact(group, text, hasAttachments = false) {
  if (hasAttachments) return null
  const value = String(text ?? '').trim()
  const members = [...group.members].sort((left, right) => right.name.length - left.name.length)
  let index = 0
  let addressed = false
  const selected = []
  let everyone = false
  const separators = /^[\s,:!?，、：！？]+/u
  const skip = () => {
    const match = separators.exec(value.slice(index))
    if (match !== null) index += match[0].length
  }
  skip()
  while (index < value.length) {
    const rest = value.slice(index)
    if (/^\/compact(?:\s|$)/i.test(rest)) break
    if (rest.startsWith('@everyone') && !/[A-Za-z0-9_]/u.test(rest.charAt(9))) {
      everyone = true
      addressed = true
      index += 9
      skip()
      continue
    }
    let matched = null
    for (const member of members) {
      const token = `@${member.name}`
      if (rest.toLowerCase().startsWith(token.toLowerCase()) &&
        !/[A-Za-z0-9_]/u.test(rest.charAt(token.length))) {
        matched = member
        break
      }
    }
    if (matched === null) break
    addressed = true
    if (!selected.some((entry) => entry.id === matched.id)) selected.push(matched)
    index += matched.name.length + 1
    skip()
  }
  if (!addressed && value.slice(0, index).trim() !== '') return null
  const commandRest = value.slice(index).trim()
  const found = /^\/compact(?:\s+([\s\S]*))?$/i.exec(commandRest)
  if (found === null) return null
  const instructions = (found[1] ?? '').trim()
  let targets = everyone ? [...group.members] : selected
  if (!everyone && targets.length === 0) {
    const mode = group.replyMode ?? { kind: 'mentions' }
    if (mode.kind === 'all') targets = [...group.members]
    else if (mode.kind === 'bot') {
      const target = group.members.find((member) => member.botId === mode.botId)
      if (target !== undefined) targets = [target]
    }
  }
  return {
    command: { name: 'compact', ...(instructions === '' ? {} : { instructions }) },
    instructions,
    targets,
    everyone,
  }
}

function seedGroupSeatTurn(turn, stamp, prompt = '') {
  if (typeof turn.sessionId !== 'string' || turn.sessionId === '') return
  const turnId = turn.operationId || turn.hostTurnId || ''
  if (turnId === '') return
  const history = botState.histories[turn.sessionId] ??= { turns: [], items: [], requests: [] }
  history.turns ??= []
  history.items ??= []
  history.requests ??= []
  if (!history.turns.some((entry) => entry.turnId === turnId)) {
    history.turns.push({
      turnId, state: 'streaming', prompt, startedAt: turn.startedAt ?? stamp,
    })
  }
}

function startSeatTurnEvent(turn, stamp, prompt = '') {
  seedGroupSeatTurn(turn, stamp, prompt)
  const sessionId = turn.sessionId || ''
  const turnId = turn.operationId || turn.hostTurnId || ''
  if (sessionId === '' || turnId === '') return
  emit(sessionId, 'turn.started', {}, turnId, false)
}

function cancelSeatTurnEvent(turn, member, stamp) {
  const sessionId = turn.sessionId || member?.sessionId || ''
  const turnId = turn.operationId || turn.hostTurnId || ''
  if (sessionId === '' || turnId === '') return
  const history = botState.histories[sessionId]
  const seatTurn = history?.turns?.find((entry) => entry.turnId === turnId)
  if (seatTurn !== undefined) {
    seatTurn.state = 'cancelled'
    seatTurn.endedAt = stamp
  }
  emit(sessionId, 'turn.cancelled', {}, turnId, false)
}

function memberHasActiveTurn(group, memberId) {
  return group.posts.some((post) => post.turns.some((turn) =>
    turn.memberId === memberId && ['delivering', 'running', 'waiting'].includes(turn.status)))
}

function createGroupPost(group, rawText, attachments = [], compact = null) {
  const text = String(rawText ?? '').trim()
  groupState.seq += 1
  const stamp = now()
  const post = {
    id: `gpost_${groupState.seq}`,
    groupId: group.id,
    seq: groupState.seq,
    text,
    unasked: false,
    ...(compact === null ? {} : { command: compact.command }),
    attachments: attachments.map((attachment) => ({
      id: attachment.id,
      name: attachment.name,
      mime: attachment.mime,
      size: attachment.size,
      path: attachment.path,
      createdAt: attachment.createdAt,
    })),
    createdAt: stamp,
    turns: [],
    receipts: [],
  }
  if (attachments.length > 0) {
    const selected = new Set(attachments.map((attachment) => attachment.id))
    for (const attachment of attachments) {
      attachment.state = 'sent'
      attachment.postId = post.id
    }
    groupState.stagedAttachments[group.id] = (groupState.stagedAttachments[group.id] ?? [])
      .filter((attachment) => !selected.has(attachment.id))
  }
  const resolved = compact !== null
    ? {
        targets: compact.targets,
        triggerKind: compact.everyone ? 'everyone' : 'mention',
      }
    : groupPostTargets(group, text)
  const { targets, triggerKind } = resolved
  const targetIds = new Set(targets.map((member) => member.id))
  for (const member of targets) {
    if (!member.hostOnline) {
      appendGroupTurn(group, post, member, {
        triggerKind,
        status: 'waiting_host',
        error: undefined,
      })
      continue
    }
    if (memberHasActiveTurn(group, member.id)) {
      appendGroupTurn(group, post, member, {
        triggerKind,
        status: 'queued',
        paused: false,
        replyText: undefined,
        startedAt: undefined,
        endedAt: undefined,
        queueText: '',
      })
      continue
    }
    if (compact !== null) {
      const operationId = `trn_group_${groupState.turnSeq + 1}`
      const turn = appendGroupTurn(group, post, member, {
        triggerKind,
        status: 'running',
        replyText: undefined,
        startedAt: stamp,
        endedAt: undefined,
        operationId,
        hostTurnId: operationId,
        sessionId: member.sessionId ?? '',
      })
      startSeatTurnEvent(turn, stamp, compact.instructions === ''
        ? '/compact'
        : `/compact ${compact.instructions}`)
      groupState.turnSeq += 1
      continue
    }
    if (member.botId === 'bot_forge' && /(build|release)/i.test(text) && !/(don't|do not|no build)/i.test(text)) {
      groupState.requestSeq += 1
      const requestId = `req_perm_${groupState.requestSeq}`
      appendGroupTurn(group, post, member, {
        triggerKind,
        status: 'waiting',
        replyText: undefined,
        pendingRequest: {
          requestId,
          turnId: `trn_host_${requestId}`,
          kind: 'permission',
          payload: {
            tool: 'Bash',
            title: 'Run the release build?',
            description: `${member.name} wants to run the release build in ${group.name}.`,
            command: 'pnpm build:release',
            allowAlways: true,
          },
        },
      })
      continue
    }
    if (member.botId === 'bot_forge' && /(question|which tag|ask me)/i.test(text)) {
      groupState.requestSeq += 1
      const requestId = `req_question_${groupState.requestSeq}`
      appendGroupTurn(group, post, member, {
        triggerKind,
        status: 'waiting',
        replyText: undefined,
        pendingRequest: {
          requestId,
          turnId: `trn_host_${requestId}`,
          kind: 'question',
          payload: {
            question: 'Which release tag should I use?',
            options: [{ label: 'v0.94.1' }, { label: 'v0.94.2' }],
          },
        },
      })
      continue
    }
    if (member.botId === 'bot_forge' && /\bfail\b/i.test(text)) {
      appendGroupTurn(group, post, member, {
        triggerKind,
        status: 'failed',
        replyText: undefined,
        error: 'The provider stopped unexpectedly.',
      })
      continue
    }
    appendGroupTurn(group, post, member, {
      triggerKind,
      status: 'completed',
      replyText: groupReplyText(group, member, text),
    })
    if (member.botId === 'bot_nova') {
      const patch = group.members.find((entry) => entry.botId === 'bot_patch')
      if (patch !== undefined && patch.hostOnline && !targetIds.has(patch.id) && /(review|plan|ship)/i.test(text)) {
        targetIds.add(patch.id)
        appendGroupTurn(group, post, patch, {
          status: 'completed',
          parentTurnId: post.turns.at(-1)?.id,
          parentMemberName: member.name,
          handoff: true,
          depth: 1,
          triggerKind: 'handoff',
          replyText: 'Checked [checklist](notes/checklist.md) — ready to ship.',
        })
      }
    }
  }
  post.unasked = post.turns.length === 0
  group.posts.push(post)
  group.stopped = false
  group.updatedAt = stamp
  syncGroup(group)
  return post
}

function groupFileListing(entries, path) {
  const table = entries ?? {}
  return table[path] ?? []
}

function fileContentPayload(path, entry) {
  return {
    path,
    data: entry.content,
    size: entry.content.length,
    etag: entry.etag,
    binary: false,
    tooLarge: false,
    missingTrailingNewline: false,
  }
}

function groupError(response, status, code, message, extra = {}) {
  json(response, status, { error: { code, message, ...extra } })
}

async function handleGroupRequest(request, response, url, path, method) {
  if (method === 'GET' || method === 'DELETE') {
    // Body is empty for these verbs; parsed below only where needed.
  }
  const readJson = async () => {
    const text = (await readBody(request)).toString('utf8')
    return text.trim() === '' ? {} : JSON.parse(text)
  }

  if (path === '/v1/ws-tickets' && method === 'POST') {
    const ticket = `tkt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
    groupState.wsTickets.add(ticket)
    json(response, 200, { ticket, expiresAt: new Date(Date.now() + 60_000).toISOString() })
    return true
  }

  const hostGroupsMatch = path.match(/^\/v1\/hosts\/([^/]+)\/groups$/)
  if (hostGroupsMatch !== null) {
    const hostId = decodeURIComponent(hostGroupsMatch[1])
    if (method === 'GET') {
      const groups = groupState.groups
        .filter((group) => group.hostId === hostId)
        .map((group) => groupSummary(group))
      json(response, 200, { groups })
      return true
    }
    if (method === 'POST') {
      const body = await readJson()
      const host = hostRecord(hostId)
      if (host === null || !host.online) {
        groupError(response, 503, 'host_offline', 'room host is offline')
        return true
      }
      const name = String(body.name ?? '').trim()
      if (name === '' || name.length > 120) {
        groupError(response, 400, 'invalid_request', 'name must be 1-120 characters')
        return true
      }
      const inputs = Array.isArray(body.members)
        ? body.members
        : (Array.isArray(body.memberBotIds) ? body.memberBotIds.map((botId) => ({ hostId, botId })) : [])
      const targets = []
      const seenTargets = new Set()
      for (const input of inputs) {
        const memberHostId = String(input?.hostId ?? '').trim()
        const botId = String(input?.botId ?? '').trim()
        if (memberHostId === '' || botId === '') {
          groupError(response, 400, 'invalid_request', 'member hostId and botId are required')
          return true
        }
        const key = `${memberHostId}:${botId}`
        if (seenTargets.has(key)) continue
        seenTargets.add(key)
        targets.push({ hostId: memberHostId, botId })
      }
      let hasLocal = false
      for (const target of targets) {
        if (target.hostId === hostId) hasLocal = true
        const targetHost = hostRecord(target.hostId)
        if (targetHost === null) {
          groupError(response, 404, 'bot_not_found', 'bot not found')
          return true
        }
        if (!targetHost.online) {
          groupError(response, 503, 'host_offline', "a member's host is offline")
          return true
        }
      }
      if (targets.length > 0 && !hasLocal) {
        groupError(response, 409, 'group_last_local_member', 'A group needs at least one bot on this computer')
        return true
      }
      const seenNames = new Set()
      const members = []
      groupState.seq += 1
      const stamp = now()
      for (const target of targets) {
        const bot = botForHost(target.hostId, target.botId)
        if (bot === null) {
          groupError(response, 404, 'bot_not_found', 'bot not found')
          return true
        }
        const nameKey = bot.name.trim().toLowerCase()
        if (seenNames.has(nameKey)) {
          groupError(response, 409, 'group_member_conflict', `a bot named ${bot.name} is already in this room`)
          return true
        }
        seenNames.add(nameKey)
        const targetHost = hostRecord(target.hostId)
        members.push(groupMember(
          `gmem_${groupState.seq}_${members.length + 1}`, bot, target.hostId, targetHost.name,
        ))
      }
      let replyMode = members.length > 0
        ? { kind: 'bot', botId: members[0].botId }
        : { kind: 'mentions' }
      if (body.replyMode !== undefined && body.replyMode !== null) {
        const normalized = normalizeGroupReplyMode(body.replyMode)
        if (normalized === null) {
          groupError(response, 400, 'invalid_request', 'replyMode.kind must be one of bot, all, mentions')
          return true
        }
        if (normalized.kind === 'bot') {
          if (normalized.botId === '') {
            groupError(response, 400, 'invalid_request', 'replyMode.botId is required')
            return true
          }
          if (!members.some((member) => member.botId === normalized.botId)) {
            groupError(response, 400, 'invalid_request', 'replyMode.botId must be a current member of this group')
            return true
          }
        }
        replyMode = normalized
      }
      const groupId = `grp_${groupState.seq}`
      const folder = `group-${slugifyGroupName(name)}`
      const group = {
        id: groupId,
        name,
        hostId: host.id,
        hostName: host.name,
        hostOnline: true,
        folder,
        workspacePath: `/home/e2e/.icode/host/${host.id}/bots/${folder}`,
        stopped: false,
        replyMode,
        localMemberCount: members.length,
        createdAt: stamp,
        updatedAt: stamp,
        members,
        posts: [],
        pendingRequests: [],
        files: [],
      }
      groupState.groups.push(group)
      groupState.files[groupId] = { '': [] }
      groupState.fileContents[groupId] = {}
      groupState.memberFiles[groupId] = {}
      groupState.memberFileContents[groupId] = {}
      groupState.stagedAttachments[groupId] = []
      groupState.attachmentFiles[groupId] = {}
      syncGroup(group)
      publishGroupChange(group.id)
      json(response, 200, { group: groupPage(group) })
      return true
    }
  }

  const groupMatch = path.match(/^\/v1\/groups\/([^/]+)(\/.*)?$/)
  if (groupMatch === null) return false
  const groupId = decodeURIComponent(groupMatch[1])
  const tail = groupMatch[2] ?? ''
  const group = groupById(groupId)
  if (group === null) {
    groupError(response, 404, 'group_not_found', 'group not found')
    return true
  }

  if (tail === '' && method === 'GET') {
    syncGroup(group)
    const shellRaw = url.searchParams.get('shell')
    const shellOnly = shellRaw === '1' || shellRaw === 'true'
    json(response, 200, { group: groupPage(group, { shellOnly }) })
    return true
  }
  if (tail === '/transcript' && method === 'GET') {
    const rawBefore = url.searchParams.get('beforeSequence')
    let beforeSequence = 0
    if (rawBefore !== null && rawBefore !== '') {
      beforeSequence = Number(rawBefore)
      if (!Number.isInteger(beforeSequence) || beforeSequence <= 0) {
        groupError(response, 400, 'invalid_request', 'invalid beforeSequence')
        return true
      }
    }
    const rawLimit = url.searchParams.get('limit')
    let limit = GROUP_PAGE_LIMIT
    if (rawLimit !== null && rawLimit !== '') {
      limit = Number(rawLimit)
      if (!Number.isInteger(limit) || limit <= 0) {
        groupError(response, 400, 'invalid_request', 'invalid limit')
        return true
      }
    }
    json(response, 200, groupTranscriptPage(group, beforeSequence, limit))
    return true
  }
  if (tail === '/file-index' && method === 'GET') {
    const files = group.files ?? []
    const rawOffset = Number(url.searchParams.get('offset') ?? '0')
    const rawLimit = Number(url.searchParams.get('limit') ?? '1000')
    const offset = Number.isInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 5000) : 1000
    json(response, 200, {
      files: files.slice(offset, offset + limit),
      hasMore: offset + limit < files.length,
    })
    return true
  }
  if (tail === '/items' && method === 'GET') {
    json(response, 200, groupItems(group, String(url.searchParams.get('memberId') ?? '').trim()))
    return true
  }
  const rowsMatch = tail.match(/^\/turns\/([^/]+)\/rows$/)
  if (rowsMatch !== null && method === 'GET') {
    const turnId = decodeURIComponent(rowsMatch[1])
    const rows = groupTurnRows(group, turnId)
    if (rows === null) {
      groupError(response, 404, 'not_found', 'turn not found')
      return true
    }
    json(response, 200, rows)
    return true
  }
  if (tail === '' && method === 'PATCH') {
    const body = await readJson()
    const hasName = body.name !== undefined && body.name !== null
    const hasMode = body.replyMode !== undefined && body.replyMode !== null
    if (!hasName && !hasMode) {
      groupError(response, 400, 'invalid_request', 'name or replyMode is required')
      return true
    }
    let name = group.name
    if (hasName) {
      name = String(body.name).trim()
      if (name === '' || name.length > 120) {
        groupError(response, 400, 'invalid_request', 'name must be 1-120 characters')
        return true
      }
    }
    let replyMode = group.replyMode
    if (hasMode) {
      const normalized = normalizeGroupReplyMode(body.replyMode)
      if (normalized === null) {
        groupError(response, 400, 'invalid_request', 'replyMode.kind must be one of bot, all, mentions')
        return true
      }
      if (normalized.kind === 'bot') {
        if (normalized.botId === '') {
          groupError(response, 400, 'invalid_request', 'replyMode.botId is required')
          return true
        }
        if (!group.members.some((member) => member.botId === normalized.botId)) {
          groupError(response, 400, 'invalid_request', 'replyMode.botId must be a current member of this group')
          return true
        }
      }
      replyMode = normalized
    }
    if (hasName) group.name = name
    if (hasMode) group.replyMode = replyMode
    group.updatedAt = now()
    publishGroupChange(group.id)
    json(response, 200, { group: groupPage(group) })
    return true
  }
  if (tail === '' && method === 'DELETE') {
    // Not expected while a group is open, but mirror the real API.
    groupState.groups = groupState.groups.filter((entry) => entry.id !== groupId)
    delete groupState.files[groupId]
    delete groupState.fileContents[groupId]
    delete groupState.memberFiles[groupId]
    delete groupState.memberFileContents[groupId]
    publishGroupsChanged()
    json(response, 200, { deleted: true })
    return true
  }
  if (tail === '/stop' && method === 'POST') {
    const body = await readJson()
    const memberId = typeof body.memberId === 'string' ? body.memberId : ''
    const stamp = now()
    const maxSeq = group.posts.reduce((max, post) => Math.max(max, post.seq), 0)
    const targets = memberId === ''
      ? group.members
      : group.members.filter((member) => member.id === memberId)
    if (memberId !== '' && targets.length === 0) {
      groupError(response, 404, 'not_found', 'member not found')
      return true
    }
    for (const post of group.posts) {
      for (const turn of post.turns) {
        if (memberId !== '' && turn.memberId !== memberId) continue
        if (['delivering', 'running', 'waiting'].includes(turn.status)) {
          const member = group.members.find((entry) => entry.id === turn.memberId)
          cancelSeatTurnEvent(turn, member, stamp)
          turn.status = 'cancelled'
          turn.error = 'Stopped'
          turn.outcome = 'stopped'
          turn.endedAt = stamp
          turn.updatedAt = stamp
          delete turn.pendingRequest
        } else if (['queued', 'waiting_host'].includes(turn.status)) {
          turn.paused = true
          turn.updatedAt = stamp
        }
      }
    }
    for (const member of targets) member.stoppedThroughSequence = maxSeq
    if (memberId === '') group.stopped = true
    group.updatedAt = stamp
    syncGroup(group)
    publishGroupChange(group.id)
    json(response, 200, { group: groupPage(group) })
    return true
  }
  if (tail === '/queue/resume' && method === 'POST') {
    const body = await readJson()
    const memberId = typeof body.memberId === 'string' ? body.memberId : ''
    const stamp = now()
    for (const member of group.members) {
      if (memberId === '' || member.id === memberId) delete member.stoppedThroughSequence
    }
    if (memberId === '') group.stopped = false
    const activeMembers = new Set()
    for (const post of group.posts) {
      for (const turn of post.turns) {
        if (['delivering', 'running', 'waiting'].includes(turn.status)) activeMembers.add(turn.memberId)
      }
    }
    for (const post of [...group.posts].sort((left, right) => left.seq - right.seq)) {
      for (const turn of post.turns) {
        if (turn.status !== 'queued') continue
        if (memberId !== '' && turn.memberId !== memberId) continue
        turn.paused = false
        if (activeMembers.has(turn.memberId)) continue
        activeMembers.add(turn.memberId)
        const member = group.members.find((entry) => entry.id === turn.memberId)
        turn.status = 'running'
        turn.startedAt = stamp
        turn.updatedAt = stamp
        turn.error = undefined
        turn.operationId ??= `trn_group_${turn.id}`
        turn.hostTurnId ??= turn.operationId
        turn.sessionId ??= member?.sessionId ?? ''
        startSeatTurnEvent(turn, stamp)
      }
    }
    group.updatedAt = stamp
    syncGroup(group)
    publishGroupChange(group.id)
    json(response, 200, { group: groupPage(group) })
    return true
  }
  const groupSteerMatch = tail.match(/^\/turns\/([^/]+)\/steer$/)
  if (groupSteerMatch !== null && method === 'POST') {
    const turnId = decodeURIComponent(groupSteerMatch[1])
    let foundPost = null
    let foundTurn = null
    for (const post of group.posts) {
      const turn = post.turns.find((entry) => entry.id === turnId)
      if (turn !== undefined) {
        foundPost = post
        foundTurn = turn
        break
      }
    }
    if (foundTurn === null || foundPost === null) {
      groupError(response, 404, 'not_found', 'turn not found')
      return true
    }
    if (foundTurn.status !== 'queued') {
      groupError(response, 409, 'group_turn_not_queued', 'only a queued message can be steered')
      return true
    }
    let active = null
    for (const post of group.posts) {
      for (const turn of post.turns) {
        if (turn.memberId === foundTurn.memberId && ['delivering', 'running', 'waiting'].includes(turn.status)) {
          active = turn
          break
        }
      }
      if (active !== null) break
    }
    if (active === null) {
      groupError(response, 409, 'chat_busy', 'the member is not running a turn')
      return true
    }
    const stamp = now()
    foundTurn.status = 'completed'
    foundTurn.outcome = 'steered'
    foundTurn.steeredInto = active.operationId || active.hostTurnId || ''
    foundTurn.endedAt = stamp
    foundTurn.updatedAt = stamp
    foundTurn.paused = false
    const member = group.members.find((entry) => entry.id === foundTurn.memberId)
    const activeSession = active.sessionId || member?.sessionId || ''
    if (activeSession !== '') {
      emit(activeSession, 'message.delta', {
        text: `Steered: ${foundTurn.queueText || foundPost.text}`,
      }, active.operationId || active.hostTurnId || '', false)
    }
    group.updatedAt = stamp
    syncGroup(group)
    publishGroupChange(group.id)
    json(response, 200, { group: groupPage(group) })
    return true
  }
  const groupSendNowMatch = tail.match(/^\/turns\/([^/]+)\/send-now$/)
  if (groupSendNowMatch !== null && method === 'POST') {
    const turnId = decodeURIComponent(groupSendNowMatch[1])
    let foundPost = null
    let foundTurn = null
    for (const post of group.posts) {
      const turn = post.turns.find((entry) => entry.id === turnId)
      if (turn !== undefined) {
        foundPost = post
        foundTurn = turn
        break
      }
    }
    if (foundTurn === null || foundPost === null) {
      groupError(response, 404, 'not_found', 'turn not found')
      return true
    }
    if (foundTurn.status !== 'queued') {
      groupError(response, 409, 'group_turn_not_queued', 'only a queued message can be sent now')
      return true
    }
    const busy = group.posts.some((post) => post.turns.some((turn) =>
      turn.memberId === foundTurn.memberId && ['delivering', 'running', 'waiting'].includes(turn.status)))
    if (busy) {
      groupError(response, 409, 'chat_busy', 'The member is busy — stop or wait for the current turn first.')
      return true
    }
    const stamp = now()
    const member = group.members.find((entry) => entry.id === foundTurn.memberId)
    if (member !== undefined) delete member.stoppedThroughSequence
    group.stopped = false
    foundTurn.status = 'running'
    foundTurn.paused = false
    foundTurn.startedAt = stamp
    foundTurn.updatedAt = stamp
    foundTurn.error = undefined
    foundTurn.operationId ??= `trn_group_${foundTurn.id}`
    foundTurn.hostTurnId ??= foundTurn.operationId
    foundTurn.sessionId ??= member?.sessionId ?? ''
    startSeatTurnEvent(foundTurn, stamp)
    group.updatedAt = stamp
    syncGroup(group)
    publishGroupChange(group.id)
    json(response, 200, { group: groupPage(group) })
    return true
  }
  const groupQueueMatch = tail.match(/^\/turns\/([^/]+)\/queue$/)
  if (groupQueueMatch !== null && (method === 'PATCH' || method === 'DELETE')) {
    const turnId = decodeURIComponent(groupQueueMatch[1])
    let foundTurn = null
    for (const post of group.posts) {
      const turn = post.turns.find((entry) => entry.id === turnId)
      if (turn !== undefined) { foundTurn = turn; break }
    }
    if (foundTurn === null) {
      groupError(response, 404, 'not_found', 'turn not found')
      return true
    }
    if (foundTurn.status !== 'queued') {
      groupError(response, 409, 'group_turn_not_queued', 'only a queued message can be edited or removed')
      return true
    }
    const stamp = now()
    if (method === 'PATCH') {
      const body = await readJson()
      const text = String(body.text ?? '').trim()
      if (text === '') {
        groupError(response, 400, 'invalid_request', 'queued message text is required')
        return true
      }
      foundTurn.queueText = text.slice(0, 4000)
    } else {
      foundTurn.status = 'cancelled'
      foundTurn.error = 'Removed from queue'
      foundTurn.outcome = 'removed_queue'
      foundTurn.queueRemoved = true
      foundTurn.endedAt = stamp
    }
    foundTurn.updatedAt = stamp
    group.updatedAt = stamp
    syncGroup(group)
    publishGroupChange(group.id)
    json(response, 200, { group: groupPage(group) })
    return true
  }
  if (tail === '/posts' && method === 'POST') {
    const body = await readJson()
    const text = String(body.text ?? '').trim()
    const rawAttachments = Array.isArray(body.attachments) ? body.attachments.map((id) => String(id)) : []
    if (text === '' && rawAttachments.length === 0) {
      groupError(response, 400, 'invalid_request', 'post text is required')
      return true
    }
    if (rawAttachments.length > 8) {
      groupError(response, 400, 'invalid_request', 'a post can include at most 8 images')
      return true
    }
    const seen = new Set()
    for (const id of rawAttachments) {
      if (seen.has(id)) {
        groupError(response, 400, 'invalid_request', 'duplicate attachment')
        return true
      }
      seen.add(id)
    }
    const staged = groupState.stagedAttachments[groupId] ?? []
    const selected = []
    for (const id of rawAttachments) {
      const attachment = staged.find((entry) => entry.id === id && entry.state === 'staged')
      if (attachment === undefined) {
        groupError(response, 400, 'invalid_request', 'attachment is not available')
        return true
      }
      selected.push(attachment)
    }
    const compact = parseFixtureCompact(group, text, rawAttachments.length > 0)
    if (compact !== null && compact.targets.length === 0) {
      groupError(response, 400, 'invalid_request', 'Mention a bot to compact, or change Replies.')
      return true
    }
    createGroupPost(group, text, selected, compact)
    publishGroupChange(group.id)
    json(response, 200, { group: groupPage(group) })
    return true
  }
  if (tail === '/attachments' && method === 'POST') {
    const data = await readBody(request)
    const mime = normalizeGroupMime(request.headers['content-type'])
    if (data.length === 0) {
      groupError(response, 400, 'chat_attachment_invalid', 'attachment is empty')
      return true
    }
    if (data.length > 3 * 1024 * 1024) {
      groupError(response, 413, 'invalid_request', 'attachment is too large')
      return true
    }
    if (!GROUP_IMAGE_EXTENSIONS.has(mime)) {
      groupError(response, 400, 'chat_attachment_invalid', 'unsupported media type')
      return true
    }
    if (!groupImageBytesMatch(mime, data)) {
      groupError(response, 400, 'chat_attachment_invalid', 'image data does not match its media type')
      return true
    }
    const staged = groupState.stagedAttachments[groupId] ??= []
    if (staged.length >= 8) {
      groupError(response, 400, 'chat_attachment_invalid', 'you can attach up to 8 images')
      return true
    }
    const id = newGroupAttachmentId()
    const name = safeGroupAttachmentName(url.searchParams.get('name'), mime)
    const attachmentPath = `.icode/attachments/${id}-${name}`
    const createdAt = now()
    const row = {
      id, groupId, postId: '', name, mime, size: data.length, path: attachmentPath,
      state: 'staged', createdAt,
    }
    staged.push(row)
    groupState.attachmentFiles[groupId] ??= {}
    groupState.attachmentFiles[groupId][id] = {
      name, mime, size: data.length, path: attachmentPath, data,
    }
    json(response, 200, {
      attachment: { attachmentId: id, name, mime, size: data.length, path: attachmentPath, createdAt },
    })
    return true
  }
  const attachmentDeleteMatch = tail.match(/^\/attachments\/([^/]+)$/)
  if (attachmentDeleteMatch !== null && method === 'DELETE') {
    const attachmentId = decodeURIComponent(attachmentDeleteMatch[1])
    const staged = groupState.stagedAttachments[groupId] ?? []
    const index = staged.findIndex((entry) => entry.id === attachmentId)
    if (index === -1) {
      const sent = group.posts.some((post) =>
        (post.attachments ?? []).some((entry) => entry.id === attachmentId))
      if (sent) groupError(response, 400, 'invalid_request', 'attachment was already sent')
      else groupError(response, 404, 'chat_attachment_not_found', 'attachment not found')
      return true
    }
    staged.splice(index, 1)
    delete groupState.attachmentFiles[groupId]?.[attachmentId]
    json(response, 200, { ok: true })
    return true
  }
  const retryMatch = tail.match(/^\/turns\/([^/]+)\/retry$/)
  if (retryMatch !== null && method === 'POST') {
    const turnId = decodeURIComponent(retryMatch[1])
    let found = null
    for (const post of group.posts) {
      const turn = post.turns.find((entry) => entry.id === turnId)
      if (turn !== undefined) {
        found = turn
        break
      }
    }
    if (found === null) {
      groupError(response, 404, 'not_found', 'turn not found')
      return true
    }
    const stamp = now()
    found.status = 'completed'
    found.attempt = (found.attempt ?? 1) + 1
    delete found.error
    found.replyText = found.replyText !== undefined && found.replyText !== ''
      ? found.replyText
      : `Retried and finished for ${group.name}.`
    found.endedAt = stamp
    found.updatedAt = stamp
    group.stopped = false
    group.updatedAt = stamp
    syncGroup(group)
    publishGroupChange(group.id)
    json(response, 200, { group: groupPage(group) })
    return true
  }
  if (tail === '/members' && method === 'POST') {
    const body = await readJson()
    const hostId = String(body.hostId ?? '').trim()
    const botId = String(body.botId ?? '').trim()
    const targetHost = hostRecord(hostId)
    const bot = botId === '' ? null : botForHost(hostId, botId)
    if (hostId === '' || botId === '') {
      groupError(response, 400, 'invalid_request', 'member hostId and botId are required')
      return true
    }
    if (targetHost === null || bot === null) {
      groupError(response, 404, 'bot_not_found', 'bot not found')
      return true
    }
    if (group.members.some((member) => member.botHostId === hostId && member.botId === botId)) {
      groupError(response, 409, 'group_member_conflict', `a bot named ${bot.name} is already in this room`)
      return true
    }
    if (group.members.some((member) => member.name.trim().toLowerCase() === bot.name.trim().toLowerCase())) {
      groupError(response, 409, 'group_member_conflict', `a bot named ${bot.name} is already in this room`)
      return true
    }
    groupState.seq += 1
    const memberId = `gmem_${groupState.seq}`
    const sessionId = `ses_group_seat_${groupState.seq}_${botId}`
    group.members.push(groupMember(memberId, bot, hostId, targetHost.name, { sessionId }))
    registerGroupSeatSessions()
    group.updatedAt = now()
    syncGroup(group)
    publishGroupChange(group.id)
    json(response, 200, { group: groupPage(group) })
    return true
  }
  const memberMatch = tail.match(/^\/members\/([^/]+)(\/.*)?$/)
  if (memberMatch !== null) {
    const memberId = decodeURIComponent(memberMatch[1])
    const memberTail = memberMatch[2] ?? ''
    const member = group.members.find((entry) => entry.id === memberId)
    if (member === undefined) {
      groupError(response, 404, 'not_found', 'member not found')
      return true
    }
    if (memberTail === '' && method === 'DELETE') {
      const roomHostCount = group.members.filter((entry) => entry.botHostId === group.hostId).length
      if (member.botHostId === group.hostId && roomHostCount <= 1) {
        groupError(response, 409, 'group_last_local_member', 'A group needs at least one bot on this computer')
        return true
      }
      if (group.replyMode?.kind === 'bot' && group.replyMode.botId === member.botId) {
        group.replyMode = { kind: 'mentions' }
      }
      const stamp = now()
      for (const post of group.posts) {
        for (const turn of post.turns) {
          if (turn.memberId === memberId && !['completed', 'failed', 'cancelled'].includes(turn.status)) {
            cancelSeatTurnEvent(turn, member, stamp)
            turn.status = 'cancelled'
            turn.error = 'Removed from the room'
            turn.endedAt = stamp
            turn.updatedAt = stamp
            delete turn.pendingRequest
          }
        }
      }
      group.members = group.members.filter((entry) => entry.id !== memberId)
      group.files = group.files.filter((entry) => entry.memberId !== memberId)
      group.updatedAt = stamp
      syncGroup(group)
      publishGroupChange(group.id)
      json(response, 200, { group: groupPage(group) })
      return true
    }
    if (memberTail === '/files' && method === 'GET') {
      const requested = url.searchParams.get('path') ?? ''
      const table = groupState.memberFiles[groupId]?.[memberId]
      json(response, 200, {
        path: requested,
        entries: requested === '' ? groupFileListing(table, '') : groupFileListing(table, requested),
        truncated: false,
      })
      return true
    }
    if (memberTail === '/file' && method === 'GET') {
      const requested = url.searchParams.get('path') ?? ''
      const entry = groupState.memberFileContents[groupId]?.[memberId]?.[requested]
      if (entry === undefined) {
        groupError(response, 404, 'path_not_found', 'path not found')
        return true
      }
      json(response, 200, fileContentPayload(requested, entry))
      return true
    }
  }
  const respondMatch = tail.match(/^\/requests\/([^/]+)\/respond$/)
  if (respondMatch !== null && method === 'POST') {
    const requestId = decodeURIComponent(respondMatch[1])
    const body = await readJson()
    let post = null
    let turn = null
    for (const candidatePost of group.posts) {
      const candidate = candidatePost.turns.find((entry) =>
        entry.pendingRequest?.requestId === requestId && entry.status === 'waiting')
      if (candidate !== undefined) {
        post = candidatePost
        turn = candidate
        break
      }
    }
    if (post === null || turn === null) {
      const answered = group.posts.some((entry) => entry.receipts.some((receipt) => receipt.requestId === requestId))
      if (answered) {
        groupError(response, 409, 'chat_request_resolved', 'this request was already answered', { requestId })
      } else {
        groupError(response, 404, 'not_found', 'request not found')
      }
      return true
    }
    const request = turn.pendingRequest
    const payload = request.payload ?? {}
    const stamp = now()
    let receiptKind = 'approval'
    let detail = ''
    let decisionLabel = ''
    let replyText = ''
    if (request.kind === 'question') {
      receiptKind = 'answer'
      detail = String(payload.question ?? payload.title ?? '')
      const answers = Array.isArray(body.answers) ? body.answers.map((value) => String(value)) : []
      decisionLabel = answers.join(', ')
      replyText = `Answered: ${decisionLabel || 'no answer'}`
    } else {
      const decision = body.decision === 'always' ? 'always' : body.decision === 'deny' ? 'deny' : 'allow'
      detail = String(payload.command ?? payload.path ?? payload.title ?? '')
      decisionLabel = decision === 'always' ? 'Allow for session' : decision === 'deny' ? 'Deny' : 'Allow once'
      replyText = decision === 'deny'
        ? 'Denied. I will not run that.'
        : decision === 'always'
          ? 'Allowed for this session — running it now.'
          : 'Approved — running it now.'
    }
    groupState.receiptSeq += 1
    post.receipts.push({
      id: `grcpt_${groupState.receiptSeq}`,
      postId: post.id,
      turnId: turn.id,
      requestId,
      kind: receiptKind,
      memberName: turn.memberName,
      detail,
      decision: decisionLabel,
      actor: 'You',
      createdAt: stamp,
    })
    turn.status = 'completed'
    turn.replyText = replyText
    delete turn.pendingRequest
    turn.endedAt = stamp
    turn.updatedAt = stamp
    group.updatedAt = stamp
    syncGroup(group)
    publishGroupChange(group.id)
    json(response, 200, { group: groupPage(group) })
    return true
  }
  if (tail === '/files' && method === 'GET') {
    const requested = url.searchParams.get('path') ?? ''
    if (requested.includes('..') || requested.startsWith('/')) {
      groupError(response, 400, 'invalid_request', 'path escapes the room workspace')
      return true
    }
    const table = groupState.files[groupId]
    if (requested !== '' && groupFileListing(table, requested).length === 0 && !(requested in (table ?? {}))) {
      groupError(response, 404, 'path_not_found', 'path not found')
      return true
    }
    json(response, 200, {
      path: requested,
      entries: groupFileListing(table, requested),
      truncated: false,
    })
    return true
  }
  if (tail === '/file/preview' && method === 'GET') {
    const requested = url.searchParams.get('path') ?? ''
    if (requested.includes('..') || requested.startsWith('/')) {
      groupError(response, 400, 'invalid_request', 'path escapes the room workspace')
      return true
    }
    const files = groupState.attachmentFiles[groupId] ?? {}
    const entry = Object.values(files).find((file) => file.path === requested)
    if (entry === undefined) {
      groupError(response, 404, 'path_not_found', 'path not found')
      return true
    }
    response.writeHead(200, {
      'Content-Type': entry.mime,
      'Cache-Control': 'private, no-store',
      'Content-Length': entry.data.length,
    })
    response.end(entry.data)
    return true
  }
  if (tail === '/file' && method === 'GET') {
    const requested = url.searchParams.get('path') ?? ''
    if (requested.includes('..') || requested.startsWith('/')) {
      groupError(response, 400, 'invalid_request', 'path escapes the room workspace')
      return true
    }
    const entry = groupState.fileContents[groupId]?.[requested]
    if (entry === undefined) {
      groupError(response, 404, 'path_not_found', 'path not found')
      return true
    }
    json(response, 200, fileContentPayload(requested, entry))
    return true
  }
  groupError(response, 404, 'not_found', `${method} ${path}`)
  return true
}

function acceptWebSocket(request, socket) {
  const key = request.headers['sec-websocket-key']
  if (typeof key !== 'string') {
    socket.destroy()
    return false
  }
  const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
  socket.write([
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '',
    '',
  ].join('\r\n'))
  return true
}

function handleSocketFrames(socket) {
  let buffered = Buffer.alloc(0)
  socket.on('data', (chunk) => {
    buffered = Buffer.concat([buffered, chunk])
    while (buffered.length >= 2) {
      const opcode = buffered[0] & 0x0f
      const masked = (buffered[1] & 0x80) !== 0
      let length = buffered[1] & 0x7f
      let offset = 2
      if (length === 126) {
        if (buffered.length < 4) return
        length = buffered.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (buffered.length < 10) return
        length = Number(buffered.readBigUInt64BE(2))
        offset = 10
      }
      const maskBytes = masked ? 4 : 0
      if (buffered.length < offset + maskBytes + length) return
      const payload = Buffer.from(buffered.subarray(offset + maskBytes, offset + maskBytes + length))
      if (masked) {
        const mask = buffered.subarray(offset, offset + 4)
        for (let index = 0; index < payload.length; index += 1) {
          payload[index] ^= mask[index % 4]
        }
      }
      buffered = buffered.subarray(offset + maskBytes + length)
      if (opcode === 0x8) {
        try {
          socket.write(wsEncodeFrame('', 0x8))
          socket.end()
        } catch {
          socket.destroy()
        }
        return
      }
      if (opcode === 0x9) {
        try {
          socket.write(wsEncodeFrame(payload.toString('utf8'), 0xa))
        } catch {
          socket.destroy()
        }
      }
    }
  })
}

function handleGroupUpgrade(request, socket, head) {
  let url
  try {
    url = new URL(request.url ?? '/', `http://${request.headers.host ?? HOST}`)
  } catch {
    socket.destroy()
    return
  }
  const hostEventsMatch = url.pathname.match(/^\/v1\/hosts\/([^/]+)\/events$/)
  if (hostEventsMatch !== null) {
    const ticket = url.searchParams.get('ticket') ?? ''
    if (!groupState.wsTickets.has(ticket)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    groupState.wsTickets.delete(ticket)
    if (!acceptWebSocket(request, socket)) return
    const client = { socket, hostId: decodeURIComponent(hostEventsMatch[1]) }
    groupState.hostClients.add(client)
    socket.on('close', () => { groupState?.hostClients.delete(client) })
    socket.on('error', () => {
      groupState?.hostClients.delete(client)
      socket.destroy()
    })
    handleSocketFrames(socket)
    socket.write(wsEncodeFrame(JSON.stringify({ type: 'ready' })))
    return
  }
  if (url.pathname !== '/v1/groups/events') {
    socket.destroy()
    return
  }
  const ticket = url.searchParams.get('ticket') ?? ''
  if (!groupState.wsTickets.has(ticket)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
    socket.destroy()
    return
  }
  groupState.wsTickets.delete(ticket)
  if (!acceptWebSocket(request, socket)) return
  if (head.length > 0) {
    // The client sent no frame before the handshake; ignore any trailing bytes.
  }
  groupState.wsClients.add(socket)
  socket.on('close', () => { groupState?.wsClients.delete(socket) })
  socket.on('error', () => {
    groupState?.wsClients.delete(socket)
    socket.destroy()
  })
  handleSocketFrames(socket)
  socket.write(wsEncodeFrame(JSON.stringify({ type: 'ready' })))
}

groupState = freshGroupState()

function botForHost(hostId, id) {
  if (hostId === botState.host.id) {
    return botState.bots.find((entry) => entry.id === id) ?? null
  }
  return botState.extraHosts?.[hostId]?.bots.find((entry) => entry.id === id) ?? null
}

function botsForHost(hostId) {
  if (hostId === botState.host.id) return botState.bots
  return botState.extraHosts?.[hostId]?.bots ?? []
}

function hostRecord(hostId) {
  if (hostId === botState.host.id) return botState.host
  return botState.extraHosts?.[hostId]?.host ?? null
}

function extraHosts() {
  return Object.values(botState.extraHosts ?? {}).map((entry) => entry.host)
}

function botFor(id) {
  const local = botState.bots.find((entry) => entry.id === id)
  if (local !== undefined) return local
  for (const extra of Object.values(botState.extraHosts ?? {})) {
    const found = extra.bots.find((entry) => entry.id === id)
    if (found !== undefined) return found
  }
  return null
}

function botSessionFor(id) {
  return botState.sessions.find((entry) => entry.id === id) ?? null
}

function registerGroupSeatSessions() {
  for (const group of groupState?.groups ?? []) {
    for (const member of group.members ?? []) {
      if (typeof member.sessionId !== 'string' || member.sessionId === '') continue
      const bot = botFor(member.botId) ?? botForHost(member.botHostId, member.botId)
      if (botSessionFor(member.sessionId) === null) {
        botState.sessions.push({
          id: member.sessionId,
          worktreeId: '',
          botId: member.botId,
          botHome: false,
          archived: false,
          title: `${member.name} seat`,
          kind: 'chat',
          harness: bot?.harness ?? 'claude',
          providerId: '',
          permissionMode: bot?.permissionMode ?? 'ask',
          state: 'live',
          exitCode: null,
          exitRequested: false,
          error: null,
          resumeAvailable: true,
          createdAt: GROUP_T0,
          updatedAt: now(),
          activity: {
            state: 'idle', toolName: null, unread: false, outcome: null, since: 1767225600000,
            source: 'hook', prompt: null, message: null, attentionKind: null, subagents: [],
          },
        })
      }
      botState.histories[member.sessionId] ??= { turns: [], items: [], requests: [] }
    }
  }
}

function botChats(botId) {
  return botState.chatsByBot[botId] ?? []
}

function activeBotChats(botId) {
  return botChats(botId).filter((entry) => (
    entry.archived !== true && (entry.groupId === undefined || entry.groupId === '')
  ))
}

function fixtureProviders() {
  return [{
    id: 'prov_e2e', harness: 'claude', name: 'E2E Provider',
    baseUrl: 'https://example.invalid', model: 'claude-sonnet-4-5',
    authStyle: '', hasKey: true,
  }]
}

function botProviderError(harness, providerId) {
  const provider = fixtureProviders().find((entry) => entry.id === providerId)
  if (provider === undefined) {
    return `provider "${providerId}" is unavailable; choose a matching provider in Bot settings`
  }
  if (provider.harness !== harness) {
    return `provider "${providerId}" does not match agent "${harness}"; choose a matching provider in Bot settings`
  }
  return null
}

function archiveBotChats(botId) {
  for (const chat of activeBotChats(botId)) {
    chat.archived = true
    chat.state = 'exited'
    chat.exitRequested = true
    chat.updatedAt = now()
    if (chat.activity !== undefined) {
      chat.activity = { ...chat.activity, state: 'unknown', attentionKind: null, unread: false }
    }
  }
}

function createBotHomeChat(botId, bot) {
  const chats = botState.chatsByBot[botId]
  botState.seq += 1
  const home = makeBotSession(
    `ses_bot_${botId}_home_${botState.seq}`, bot, true, 'live', bot.name,
  )
  chats.unshift(home)
  botState.sessions.push(home)
  return home
}


function fixtureLayoutNormalizeName(name) {
  return String(name ?? '').trim().normalize('NFKC').toLowerCase()
}

function fixtureLayoutClone(layout) {
  return JSON.parse(JSON.stringify(layout))
}

function fixtureFolderSlot(folderId) {
  return `folder:${folderId}`
}

function fixtureLayoutKeyLocation(layout, key) {
  for (const folder of layout.folders) {
    const index = folder.keys.indexOf(key)
    if (index !== -1) return { kind: 'folder', folderId: folder.id, index }
  }
  if (key.startsWith('folder:')) return null
  const index = layout.root.indexOf(key)
  return index === -1 ? null : { kind: 'root', index }
}

function fixtureLayoutRemoveKey(layout, key) {
  for (const folder of layout.folders) {
    folder.keys = folder.keys.filter((entry) => entry !== key)
  }
  layout.root = layout.root.filter((entry) => entry !== key)
}

function fixtureLayoutPlacement(placement) {
  const kind = placement?.kind ?? 'last'
  if (kind === 'first' || kind === 'last') return { kind }
  if (kind === 'before' || kind === 'after') {
    if (!placement?.ref) throw new Error('placement.ref is required')
    return { kind, ref: String(placement.ref) }
  }
  throw new Error(`unknown placement kind ${kind}`)
}

function fixtureApplyLayoutOp(ws, op) {
  const layout = fixtureLayoutClone(ws.layout)
  const placement = fixtureLayoutPlacement(op.placement)
  const insertAt = (entries, index, value) => {
    const next = [...entries]
    next.splice(Math.max(0, Math.min(index, next.length)), 0, value)
    return next
  }
  switch (op.type) {
    case 'move_key': {
      const key = String(op.key ?? '')
      if (key === '' || key.startsWith('folder:')) throw new Error('key must be a non-empty bot or group key')
      const target = op.target
      if (!target || (target.kind !== 'folder' && target.kind !== 'root')) throw new Error('target is required')
      if (target.kind === 'folder') {
        const folder = layout.folders.find((entry) => entry.id === target.folderId)
        if (!folder) throw new Error(`folder ${target.folderId} not found`)
        fixtureLayoutRemoveKey(layout, key)
        if (placement.kind === 'first') folder.keys = insertAt(folder.keys, 0, key)
        else if (placement.kind === 'last') folder.keys.push(key)
        else {
          const index = folder.keys.indexOf(placement.ref)
          if (index === -1) throw new Error(`placement reference ${placement.ref} is not in folder`)
          folder.keys = insertAt(folder.keys, index + (placement.kind === 'after' ? 1 : 0), key)
        }
      } else {
        fixtureLayoutRemoveKey(layout, key)
        if (placement.kind === 'first') layout.root = insertAt(layout.root, 0, key)
        else if (placement.kind === 'last') layout.root.push(key)
        else {
          const index = layout.root.indexOf(placement.ref)
          if (index === -1) throw new Error(`placement reference ${placement.ref} is not in root`)
          layout.root = insertAt(layout.root, index + (placement.kind === 'after' ? 1 : 0), key)
        }
      }
      return layout
    }
    case 'move_folder': {
      const folder = layout.folders.find((entry) => entry.id === op.folderId)
      if (!folder) throw new Error(`folder ${op.folderId} not found`)
      const slot = fixtureFolderSlot(folder.id)
      const root = layout.root.filter((entry) => entry !== slot)
      if (placement.kind === 'first') layout.root = insertAt(root, 0, slot)
      else if (placement.kind === 'last') layout.root = [...root, slot]
      else {
        const index = root.indexOf(placement.ref)
        if (index === -1) throw new Error(`placement reference ${placement.ref} is not in root`)
        layout.root = insertAt(root, index + (placement.kind === 'after' ? 1 : 0), slot)
      }
      return layout
    }
    case 'create_folder': {
      const name = String(op.name ?? '').trim()
      if (name === '') throw new Error('folder name is required')
      const normalized = fixtureLayoutNormalizeName(name)
      if (layout.folders.some((entry) => fixtureLayoutNormalizeName(entry.name) === normalized)) {
        throw new Error(`a folder named "${name}" already exists`)
      }
      const keys = []
      const seen = new Set()
      for (const key of Array.isArray(op.keys) ? op.keys : []) {
        if (typeof key !== 'string' || key === '' || key.startsWith('folder:')) throw new Error('invalid member key')
        if (seen.has(key)) throw new Error('duplicate member key')
        if (fixtureLayoutKeyLocation(layout, key)?.kind === 'folder') {
          throw new Error(`key ${key} already belongs to another folder`)
        }
        seen.add(key)
        keys.push(key)
      }
      ws.folderSeq += 1
      const id = `fld_${ws.folderSeq.toString(16).padStart(10, '0')}`
      const folder = { id, name, keys }
      if (typeof op.icon === 'string' && op.icon !== '') folder.icon = op.icon
      layout.folders.push(folder)
      layout.root = layout.root.filter((entry) => !seen.has(entry))
      layout.root.push(fixtureFolderSlot(id))
      return layout
    }
    case 'rename_folder': {
      const folder = layout.folders.find((entry) => entry.id === op.folderId)
      if (!folder) throw new Error(`folder ${op.folderId} not found`)
      const name = String(op.name ?? '').trim()
      if (name === '') throw new Error('folder name is required')
      const normalized = fixtureLayoutNormalizeName(name)
      if (layout.folders.some((entry) => entry.id !== folder.id && fixtureLayoutNormalizeName(entry.name) === normalized)) {
        throw new Error(`a folder named "${name}" already exists`)
      }
      folder.name = name
      return layout
    }
    case 'set_folder_icon': {
      const folder = layout.folders.find((entry) => entry.id === op.folderId)
      if (!folder) throw new Error(`folder ${op.folderId} not found`)
      if (typeof op.icon === 'string' && op.icon !== '') folder.icon = op.icon
      else delete folder.icon
      return layout
    }
    case 'delete_folder': {
      const index = layout.folders.findIndex((entry) => entry.id === op.folderId)
      if (index === -1) throw new Error(`folder ${op.folderId} not found`)
      const folder = layout.folders[index]
      const slot = fixtureFolderSlot(folder.id)
      const slotIndex = layout.root.indexOf(slot)
      if (slotIndex === -1) layout.root.push(...folder.keys)
      else layout.root.splice(slotIndex, 1, ...folder.keys)
      layout.folders.splice(index, 1)
      return layout
    }
    case 'set_folder_members': {
      const folder = layout.folders.find((entry) => entry.id === op.folderId)
      if (!folder) throw new Error(`folder ${op.folderId} not found`)
      if (!Array.isArray(op.keys)) throw new Error('keys is required')
      const blocked = new Set()
      for (const other of layout.folders) {
        if (other.id === folder.id) continue
        for (const key of other.keys) blocked.add(key)
      }
      const keys = []
      const seen = new Set()
      for (const key of op.keys) {
        if (typeof key !== 'string' || key === '' || key.startsWith('folder:')) continue
        if (blocked.has(key) || seen.has(key)) continue
        seen.add(key)
        keys.push(key)
      }
      const current = folder.keys
      const nextSet = new Set(keys)
      const currentSet = new Set(current)
      const removed = current.filter((key) => !nextSet.has(key))
      const added = new Set(keys.filter((key) => !currentSet.has(key)))
      folder.keys = keys
      layout.root = layout.root.filter((entry) => !added.has(entry))
      layout.root.push(...removed)
      return layout
    }
    default:
      throw new Error(`unknown layout op ${op.type}`)
  }
}

function fixtureLayoutConflict(response, ws) {
  json(response, 409, {
    error: {
      code: 'layout_conflict',
      message: 'the sidebar layout changed since it was loaded',
      details: { layout: ws.layout, revision: ws.revision },
    },
    layout: ws.layout,
    revision: ws.revision,
  })
}

async function handleWorkbenchLayoutRequest(request, response, url, path, method) {
  const ws = botState.workbenchLayout
  if (path === '/v1/workbench/layout' && method === 'GET') {
    json(response, 200, { layout: ws.layout, revision: ws.revision })
    return true
  }
  if (path === '/v1/workbench/layout' && method === 'PUT') {
    const text = (await readBody(request)).toString('utf8')
    const body = text.trim() === '' ? {} : JSON.parse(text)
    const layout = body.layout
    if (!layout || layout.version !== 1 || !Array.isArray(layout.folders) || !Array.isArray(layout.root)) {
      groupError(response, 400, 'invalid_request', 'invalid layout')
      return true
    }
    if (ws.revision === 0) {
      if (body.baseRevision !== undefined && body.baseRevision !== 0) {
        fixtureLayoutConflict(response, ws)
        return true
      }
      ws.layout = fixtureLayoutClone(layout)
      ws.revision = 1
      json(response, 200, { layout: ws.layout, revision: ws.revision })
      broadcastGroupEvent({ type: 'workbench.layout.changed', revision: ws.revision })
      return true
    }
    if (body.baseRevision !== ws.revision) {
      fixtureLayoutConflict(response, ws)
      return true
    }
    ws.layout = fixtureLayoutClone(layout)
    ws.revision += 1
    json(response, 200, { layout: ws.layout, revision: ws.revision })
    broadcastGroupEvent({ type: 'workbench.layout.changed', revision: ws.revision })
    return true
  }
  if (path === '/v1/workbench/layout/ops' && method === 'POST') {
    const text = (await readBody(request)).toString('utf8')
    const body = text.trim() === '' ? {} : JSON.parse(text)
    const ops = body.op ? [body.op] : (Array.isArray(body.ops) ? body.ops : [])
    if (ops.length === 0) {
      groupError(response, 400, 'invalid_request', 'op or ops is required')
      return true
    }
    if (typeof body.baseRevision !== 'number') {
      groupError(response, 400, 'invalid_request', 'baseRevision is required')
      return true
    }
    const applied = new Set(ws.appliedOps)
    const allApplied = ops.every((op) => typeof op.opId === 'string' && op.opId !== '' && applied.has(op.opId))
    if (body.baseRevision !== ws.revision) {
      if (allApplied) {
        json(response, 200, { layout: ws.layout, revision: ws.revision })
        return true
      }
      fixtureLayoutConflict(response, ws)
      return true
    }
    let revision = ws.revision
    let layout = fixtureLayoutClone(ws.layout)
    const newApplied = [...ws.appliedOps]
    try {
      for (const op of ops) {
        if (typeof op.opId === 'string' && op.opId !== '') {
          if (newApplied.includes(op.opId)) continue
        }
        const scratch = { ...ws, layout, folderSeq: ws.folderSeq }
        const next = fixtureApplyLayoutOp(scratch, op)
        ws.folderSeq = scratch.folderSeq
        if (JSON.stringify(next) !== JSON.stringify(layout)) {
          layout = next
          revision += 1
        }
        if (typeof op.opId === 'string' && op.opId !== '') newApplied.push(op.opId)
      }
    } catch (error) {
      groupError(response, 400, 'invalid_request', error instanceof Error ? error.message : 'invalid layout op')
      return true
    }
    ws.layout = layout
    ws.appliedOps = newApplied
    if (revision !== ws.revision) {
      ws.revision = revision
      broadcastGroupEvent({ type: 'workbench.layout.changed', revision: ws.revision })
    }
    json(response, 200, { layout: ws.layout, revision: ws.revision })
    return true
  }
  return false
}

function freshState() {
  seq = 0
  ordinal = 100
  turnCounter = 0
  const session = baseSession()
  return {
    session,
    sessions: [session],
    repos: [],
    worktrees: [],
    workerNav: null,
    worktreePathExists: true,
    worktreeBranchExists: true,
    turns: [{
      turnId: 'trn_default', state: 'completed', prompt: 'Fix the rule',
      startedAt: '2026-01-01T00:00:00.000Z', endedAt: '2026-01-01T00:00:03.000Z',
    }],
    items: [{
      ordinal: 1, turnId: 'trn_default', kind: 'message.completed',
      payload: { messageId: 'm_default', text: 'All tests pass.' },
      createdAt: '2026-01-01T00:00:02', updatedAt: '2026-01-01T00:00:02',
    }],
    requests: [],
    queue: [],
    attachments: [],
    sentAttachments: [],
    commands: [
      { name: 'review', description: 'Review the current diff', kind: 'command' },
      { name: 'fixture-skill', description: 'A fixture skill', kind: 'skill' },
    ],
    files: [
      { name: 'src', path: 'src', kind: 'directory' },
      { name: 'README.md', path: 'README.md', kind: 'file' },
    ],
    fileTree: {
      src: [
        { name: 'claude.ts', path: 'src/claude.ts', kind: 'file' },
        { name: 'main.ts', path: 'src/main.ts', kind: 'file' },
        { name: 'release notes.md', path: 'src/release notes.md', kind: 'file' },
      ],
    },
    events: [],
    queuePause: null,
    holdTurns: false,
    failHistory: 0,
    supportsTaskStop: true,
    subagentTranscripts: {},
    stoppedTaskIds: [],
    reviewThreads: [],
    reviewViews: [],
    reviewSeq: 0,
    gitStatus: {
      branch: 'feature/review',
      headOid: 'abc123',
      upstream: 'origin/feature/review',
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [{
        path: 'src/auth/session.ts',
        code: ' M',
        area: 'unstaged',
        status: 'modified',
        additions: 2,
        deletions: 0,
      }],
      untracked: [],
      conflicted: [],
      clean: false,
      statusLength: 1,
      revision: 'rev-e2e-1',
    },
    gitDiffs: { 'src/auth/session.ts': REVIEW_PATCH },
  }
}

function emit(sessionId, type, data = {}, turnId = '', durableOrdinal = false) {
  seq += 1
  const event = { sessionId, turnId, ordinal: durableOrdinal ? ++ordinal : 0, type, data }
  state.events.push({ seq, event })
  broadcastHostEvent(null, {
    kind: 'chat.event', chat: [event], repo: null, worktree: null, session: null,
    removedId: null, dropped: 0,
  })
  return event
}

function queuePayload() {
  return state.queue.map((item) => ({
    queueId: item.queueId, position: item.position, text: item.text,
    attachments: item.attachments, author: item.author, createdAt: item.createdAt,
  }))
}

function activeTurn() {
  return state.turns.find((turn) =>
    turn.state === 'pending' || turn.state === 'streaming' || turn.state === 'waiting_input') ?? null
}

function enqueuePrompt(sessionId, text, attachments) {
  const queueId = `que_${state.queue.length + 1}_${Date.now()}`
  state.queue.push({
    queueId, position: state.queue.length + 1, text,
    attachments: attachments ?? [], author: 'e2e', createdAt: now(),
  })
  emitQueue(sessionId)
  return queueId
}

function emitQueue(sessionId) {
  emit(sessionId, 'queue.updated', {
    queue: queuePayload(),
    ...(state.queuePause === null ? {} : { pause: state.queuePause }),
  })
}

function json(response, status, value) {
  const body = JSON.stringify(value)
  response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) })
  response.end(body)
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

function sessionFor(id) {
  if (id === state.session.id) return state.session
  if (state.workerNav?.session?.id === id) return state.workerNav.session
  return state.sessions.find((entry) => entry.id === id) ?? botSessionFor(id)
}

function simulateTurn(sessionId, text, attachments) {
  turnCounter += 1
  const turnId = `trn_live_${turnCounter}`
  const matched = state.attachments.filter((attachment) =>
    (attachments ?? []).includes(attachment.attachmentId))
  const attachmentNames = matched.map((attachment) => attachment.name)
  const attachmentRefs = matched.map(({ attachmentId, name, mime, size }) => ({
    attachmentId, name, mime, size,
  }))
  state.sentAttachments.push(...matched)
  state.turns.push({
    turnId, state: 'streaming', prompt: text, attachments: attachmentNames, attachmentRefs,
    startedAt: now(),
  })
  state.attachments = state.attachments.filter(
    (attachment) => !(attachments ?? []).includes(attachment.attachmentId),
  )
  if (botSessionFor(sessionId) !== null) {
    const history = botState.histories[sessionId] ?? { turns: [], items: [], requests: [] }
    botState.histories[sessionId] = history
    history.turns = history.turns ?? []
    history.items = history.items ?? []
    history.requests = history.requests ?? []
    history.turns.push({
      turnId, state: 'completed', prompt: text, attachments: attachmentNames, attachmentRefs,
      startedAt: now(), endedAt: now(),
    })
    history.items.push({
      ordinal: ++ordinal, turnId, kind: 'message.completed',
      payload: { messageId: `msg_${turnCounter}`, text: `Echo: ${text}` },
      createdAt: now(), updatedAt: now(),
    })
  }
  emit(sessionId, 'turn.started', {}, turnId)
  if (state.holdTurns) {
    setTimeout(() => {
      emit(sessionId, 'message.delta', { text: 'Working…' }, turnId)
      emit(sessionId, 'message.completed', {
        messageId: `msg_hold_${turnCounter}`, text: `Echo: ${text}`,
      }, turnId, true)
    }, 20)
    return turnId
  }
  setTimeout(() => {
    emit(sessionId, 'message.delta', { text: 'Echo: ' }, turnId)
  }, 20)
  setTimeout(() => {
    emit(sessionId, 'message.delta', { text }, turnId)
  }, 50)
  setTimeout(() => {
    const messageId = `msg_${turnCounter}`
    emit(sessionId, 'message.completed', { messageId, text: `Echo: ${text}` }, turnId, true)
    const turn = state.turns.find((entry) => entry.turnId === turnId)
    if (turn !== undefined) {
      turn.state = 'completed'
      turn.endedAt = now()
    }
    emit(sessionId, 'turn.completed', { stopReason: 'end_turn' }, turnId)
  }, 90)
  return turnId
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? HOST}`)
  const path = url.pathname
  const method = request.method ?? 'GET'

  if (path === '/v1/e2e/reset' && method === 'POST') {
    const body = await readBody(request)
    const override = body.length === 0 ? {} : JSON.parse(body.toString('utf8'))
    state = freshState()
    botState = freshBotState()
    replaceGroupState(override)
    for (const [key, value] of Object.entries(override)) {
      if (key in state) state[key] = value
    }
    if (Array.isArray(override.botSessions)) botState.sessions.push(...override.botSessions)
    if (override.botSubagentHistories !== undefined) botState.subagentHistories = override.botSubagentHistories
    if (override.botStoppedTasks !== undefined) botState.stoppedTaskIds = override.botStoppedTasks
    registerGroupSeatSessions()
    if (override.session !== undefined) {
      state.session = { ...baseSession(), ...override.session }
      state.sessions = override.sessions ?? [state.session]
    }
    if (Array.isArray(override.extraSessions)) {
      state.sessions.push(...override.extraSessions)
    }
    if (override.botWorkers !== undefined) {
      botState.workersByBot = override.botWorkers
    }
    if (override.botHistories !== undefined) {
      botState.histories = override.botHistories
    }
    if (override.botHistories !== undefined) registerGroupSeatSessions()
    if (override.botFiles !== undefined) {
      botState.botFiles = override.botFiles
    }
    if (override.botFileContents !== undefined) {
      botState.botFileContents = override.botFileContents
    }
    if (override.bots !== undefined) {
      botState.bots = override.bots
    }
    if (Array.isArray(override.botAudit)) {
      botState.botAudit = override.botAudit
    }
    if (override.workbenchLayout !== undefined) {
      botState.workbenchLayout = freshWorkbenchLayout(override.workbenchLayout)
    }
    if (override.botChats !== undefined) {
      botState.chatsByBot = override.botChats
      botState.sessions = Object.values(override.botChats).flat()
    }
    if (Array.isArray(override.extraHosts)) {
      botState.extraHosts = {}
      for (const spec of override.extraHosts) {
        const id = String(spec?.id ?? '').trim()
        if (id === '') continue
        const host = {
          id,
          name: String(spec.name ?? id),
          online: spec.online !== false,
          platform: spec.platform ?? 'darwin',
          arch: spec.arch ?? 'arm64',
          version: 'test',
          revoked: false,
          lastSeenAt: now(),
        }
        botState.extraHosts[id] = {
          host,
          bots: Array.isArray(spec.bots) ? spec.bots : [],
        }
      }
    }
    json(response, 200, { ok: true })
    return
  }

  if (path === '/v1/e2e/state' && method === 'GET') {
    json(response, 200, {
      session: state.session, sessions: state.sessions, turns: state.turns,
      items: state.items, requests: state.requests, queue: state.queue, queuePause: state.queuePause,
      attachments: state.attachments, stoppedTaskIds: state.stoppedTaskIds, seq,
      bots: botState.bots, hosts: [botState.host, ...extraHosts()],
      workers: botState.workersByBot,
      botSessions: botState.sessions,
      botStoppedTaskIds: botState.stoppedTaskIds ?? [],
      botHistories: botState.histories,
      lastWorkerRespond: botState.lastWorkerRespond,
      lastWorkerCleanup: botState.lastWorkerCleanup,
      groups: groupState.groups,
      groupFiles: groupState.files,
      groupFileContents: groupState.fileContents,
    })
    return
  }

  if (path === '/v1/e2e/events' && method === 'GET') {
    const since = Number(url.searchParams.get('since') ?? '0')
    const sessionId = url.searchParams.get('sessionId') ?? ''
    const events = state.events
      .filter((entry) => entry.seq > since && entry.event.sessionId === sessionId)
      .map((entry) => entry.event)
    json(response, 200, { seq, events })
    return
  }

  if (path === '/v1/e2e/emit' && method === 'POST') {
    const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
    const sessionId = body.sessionId ?? state.session.id
    emit(sessionId, body.type, body.data ?? {}, body.turnId ?? '', body.ordinal === true)
    json(response, 200, { ok: true })
    return
  }

  if (path === '/v1/hosts' && method === 'GET') {
    json(response, 200, { hosts: [botState.host, ...extraHosts()] })
    return
  }

  if (await handleWorkbenchLayoutRequest(request, response, url, path, method)) {
    return
  }

  if (await handleGroupRequest(request, response, url, path, method)) {
    return
  }

  if (path === '/v1/providers' && method === 'GET') {
    json(response, 200, { providers: fixtureProviders() })
    return
  }

  const rest = path.replace(/^\/v1\/hosts\/[^/]+/, '')
  const hostMatch = path.match(/^\/v1\/hosts\/([^/]+)/)
  const hostId = hostMatch?.[1] ?? 'hst_e2e'

  if (rest === '/repos' && method === 'GET') {
    json(response, 200, { repositories: state.repos ?? [], truncated: false })
    return
  }

  const repoMatch = rest.match(/^\/repos\/([^/]+)(\/worktrees)?$/)
  if (repoMatch !== null && method === 'GET') {
    const repoId = decodeURIComponent(repoMatch[1])
    const nav = state.workerNav
    const repo = (state.repos ?? []).find((entry) => entry.id === repoId)
      ?? (nav?.repo?.id === repoId ? nav.repo : undefined)
    if (repo === undefined) {
      json(response, 404, { error: { code: 'repo_not_found', message: 'repo not found' } })
      return
    }
    if (repoMatch[2] === '/worktrees') {
      const worktrees = (state.worktrees ?? []).filter((entry) => entry.repoId === repoId)
      if (nav?.worktree?.repoId === repoId && !worktrees.some((entry) => entry.id === nav.worktree.id)) {
        worktrees.push(nav.worktree)
      }
      json(response, 200, { worktrees, truncated: false })
      return
    }
    json(response, 200, { repo })
    return
  }

  const removalPreviewMatch = rest.match(/^\/worktrees\/([^/]+)\/removalPreview$/)
  if (removalPreviewMatch !== null && method === 'GET') {
    const worktreeId = decodeURIComponent(removalPreviewMatch[1])
    const nav = state.workerNav
    const worktree = (state.worktrees ?? []).find((entry) => entry.id === worktreeId)
      ?? (nav?.worktree?.id === worktreeId ? nav.worktree : undefined)
    if (worktree === undefined) {
      json(response, 404, { error: { code: 'worktree_not_found', message: 'worktree not found' } })
      return
    }
    const sessions = state.sessions.filter((entry) => entry.worktreeId === worktreeId)
    if (nav?.session?.worktreeId === worktreeId && !sessions.some((entry) => entry.id === nav.session.id)) {
      sessions.push(nav.session)
    }
    json(response, 200, {
      pathExists: state.worktreePathExists !== false,
      dirtyFiles: 0,
      dirtyExact: true,
      unmergedCommits: 0,
      branch: worktree.branch,
      branchExists: state.worktreeBranchExists !== false,
      sessionCount: sessions.length,
    })
    return
  }

  const worktreeMatch = rest.match(/^\/worktrees\/([^/]+)$/)
  if (worktreeMatch !== null && method === 'GET') {
    const worktreeId = decodeURIComponent(worktreeMatch[1])
    const nav = state.workerNav
    const worktree = (state.worktrees ?? []).find((entry) => entry.id === worktreeId)
      ?? (nav?.worktree?.id === worktreeId ? nav.worktree : undefined)
    if (worktree === undefined) {
      json(response, 404, { error: { code: 'worktree_not_found', message: 'worktree not found' } })
      return
    }
    json(response, 200, { worktree })
    return
  }

  if (rest === '/fs/browse' && method === 'POST') {
    const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
    const current = typeof body.path === 'string' && body.path !== '' ? body.path : '/home/e2e'
    let entries = []
    if (current === '/home/e2e') {
      entries = [
        { name: 'work', path: '/home/e2e/work', hasGit: false },
        { name: 'projects', path: '/home/e2e/projects', hasGit: true },
      ]
    } else if (current === '/home') {
      entries = [{ name: 'e2e', path: '/home/e2e', hasGit: false }]
    } else if (current === '/') {
      entries = [{ name: 'home', path: '/home', hasGit: false }]
    }
    const parent = current === '/' ? '' : (current.slice(0, current.lastIndexOf('/')) || '/')
    json(response, 200, {
      path: current, parent, home: '/home/e2e', entries, truncated: false,
    })
    return
  }

  if (rest === '/harnesses' && method === 'GET') {
    json(response, 200, {
      harnesses: [
        {
          id: 'claude', label: 'Claude Code', group: 'primary', status: 'available',
          version: '2.1.0',
          capabilities: {
            hook: true, program: true, title: true, plugin: true, chat: true,
            chatPermissionModes: ['ask', 'accept-edits', 'auto', 'full-access'],
            chatSteer: true, chatQuestions: true, chatImages: true, chatCommands: true,
            chatInstructions: true,
          },
        },
        {
          id: 'codex', label: 'Codex', group: 'primary', status: 'available',
          capabilities: {
            hook: false, program: false, title: false, plugin: false, chat: true,
            chatPermissionModes: ['ask', 'auto', 'full-access'], chatSteer: true,
            chatQuestions: true, chatImages: true, chatCommands: true,
          },
        },
        {
          id: 'antigravity', label: 'Antigravity', group: 'primary', status: 'available',
          capabilities: {
            hook: false, program: false, title: false, plugin: false, chat: true,
            chatPermissionModes: ['ask', 'full-access'],
            chatSteer: false, chatQuestions: true, chatImages: false,
            chatCommands: false, chatInstructions: true,
          },
        },
      ],
      truncated: false,
    })
    return
  }

  if (rest === '/bots' && method === 'GET') {
    json(response, 200, {
      bots: botsForHost(hostId),
      workspaceRoot: BOT_WORKSPACE_ROOT,
    })
    return
  }

  if (rest === '/bots' && method === 'POST') {
    const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
    const slug = String(body.name ?? 'bot').trim().toLowerCase()
      .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'bot'
    let id = `bot_${slug}`
    let suffix = 2
    while (botFor(id) !== null) {
      id = `bot_${slug}_${suffix}`
      suffix += 1
    }
    botState.seq += 1
    const bot = {
      ...makeBot(id, String(body.name ?? 'Bot').trim(), body.role ?? '', body.avatarShape ?? 'orb',
        body.avatarColor ?? 'ink', body.permissionMode ?? 'ask',
        { avatarSprite: body.avatarSprite, avatarAccent: body.avatarAccent }),
      harness: body.harness ?? 'claude',
      providerId: body.providerId ?? '',
      model: body.model ?? '',
      instructions: body.instructions ?? '',
      workspacePath: body.workspacePath ?? `${BOT_WORKSPACE_ROOT}/${id}`,
      workspaceManaged: body.workspacePath === undefined,
      createdAt: now(), updatedAt: now(),
    }
    botState.bots.push(bot)
    botState.chatsByBot[id] = []
    json(response, 200, { bot })
    return
  }

  const workerMatch = rest.match(/^\/bots\/([^/]+)\/workers(?:\/([^/]+)\/(stop|respond|cleanup))?$/)
  if (workerMatch !== null) {
    const botId = decodeURIComponent(workerMatch[1])
    if (botFor(botId) === null) {
      json(response, 404, { error: { code: 'bot_not_found', message: 'bot not found' } })
      return
    }
    const workers = botState.workersByBot[botId] ?? []
    if (workerMatch[2] === undefined && method === 'GET') {
      json(response, 200, { workers })
      return
    }
    if (workerMatch[2] !== undefined && method === 'POST') {
      const workerId = decodeURIComponent(workerMatch[2])
      const worker = workers.find((entry) => entry.id === workerId)
      if (worker === undefined) {
        json(response, 404, { error: { code: 'not_found', message: 'worker not found' } })
        return
      }
      if (workerMatch[3] === 'cleanup') {
        const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
        if (['starting', 'running', 'waiting'].includes(worker.status)) {
          json(response, 400, { error: { code: 'invalid_request', message: 'worker is still active' } })
          return
        }
        if (!worker.cleanedAt) {
          if (!worker.worktreeId) {
            json(response, 400, { error: { code: 'invalid_request', message: 'worker has no worktree to clean up' } })
            return
          }
          const worktreeId = worker.worktreeId
          state.worktrees = (state.worktrees ?? []).filter((entry) => entry.id !== worktreeId)
          if (state.workerNav?.worktree?.id === worktreeId) {
            state.workerNav = { ...state.workerNav, worktree: null, session: null }
          }
          state.sessions = state.sessions.filter((entry) => entry.id !== worker.sessionId)
          botState.sessions = botState.sessions.filter((entry) => entry.id !== worker.sessionId)
          worker.cleanedAt = now()
          worker.updatedAt = now()
          botState.lastWorkerCleanup = { workerId, body }
        }
        json(response, 200, { worker })
        return
      }
      if (workerMatch[3] === 'respond') {
        const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
        const pending = worker.pendingRequest
        if (!pending || pending.requestId !== body.requestId) {
          json(response, 409, { error: { code: 'chat_request_resolved', message: 'this worker request was already answered' } })
          return
        }
        botState.lastWorkerRespond = { workerId, body }
        const payload = pending.payload ?? {}
        const receipt = pending.kind === 'question'
          ? {
              kind: 'question_answered', workerId: worker.id, workerTitle: worker.title,
              repo: worker.repoName, branch: worker.branch, requestId: pending.requestId,
              question: payload.question ?? '', answer: (body.answers ?? []).join('\n'),
              actor: 'you',
            }
          : {
              kind: 'permission_decided', workerId: worker.id, workerTitle: worker.title,
              repo: worker.repoName, branch: worker.branch, requestId: pending.requestId,
              decision: body.decision === 'always' ? 'allow_session' : body.decision === 'deny' ? 'deny' : 'allow_once',
              command: payload.command ?? '', actor: 'you',
            }
        const chatId = worker.botChatId
        if (chatId) {
          const history = botState.histories[chatId] ??= { turns: [], items: [], requests: [] }
          history.turns = history.turns ?? []
          history.turns.push({
            turnId: `trn_evt_${worker.id}_${history.turns.length + 1}`,
            state: 'completed', prompt: JSON.stringify(receipt),
            origin: 'worker_event', originRef: worker.id,
            startedAt: now(), endedAt: now(),
          })
        }
        delete worker.pendingRequest
        worker.waitReason = ''
        worker.status = 'running'
        worker.updatedAt = now()
        json(response, 200, { worker })
        return
      }
      worker.status = 'stopped'
      delete worker.pendingRequest
      worker.updatedAt = now()
      for (const group of groupState?.groups ?? []) {
        for (const member of group.members ?? []) {
          for (const active of member.activeWorkers ?? []) {
            if (active.id === worker.id) active.status = 'stopped'
          }
          for (const post of group.posts ?? []) {
            for (const turn of post.turns ?? []) {
              for (const linked of turn.workers ?? []) {
                if (linked.id === worker.id) linked.status = 'stopped'
              }
            }
          }
        }
      }
      json(response, 200, { worker })
      return
    }
  }

  const botFilesMatch = rest.match(/^\/bots\/([^/]+)\/(files|file)$/)
  if (botFilesMatch !== null && method === 'GET') {
    const botId = decodeURIComponent(botFilesMatch[1])
    const bot = botFor(botId)
    if (bot === null) {
      json(response, 404, { error: { code: 'bot_not_found', message: 'bot not found' } })
      return
    }
    if (botFilesMatch[2] === 'files') {
      const requested = url.searchParams.get('path') ?? ''
      const files = botState.botFiles?.[botId] ?? {}
      json(response, 200, {
        path: requested,
        entries: requested === '' ? (files[''] ?? []) : (files[requested] ?? []),
        truncated: false,
      })
      return
    }
    const requested = url.searchParams.get('path') ?? ''
    const entry = botState.botFileContents?.[botId]?.[requested]
    if (entry === undefined) {
      json(response, 404, { error: { code: 'path_not_found', message: 'path not found' } })
      return
    }
    json(response, 200, {
      path: requested, data: entry.content, size: entry.content.length, etag: entry.etag,
      binary: false, tooLarge: false, missingTrailingNewline: false,
    })
    return
  }

  const botAuditMatch = rest.match(/^\/bots\/([^/]+)\/audit$/)
  if (botAuditMatch !== null && method === 'GET') {
    const botId = decodeURIComponent(botAuditMatch[1])
    const requested = Number(url.searchParams.get('limit') ?? '50')
    const limit = Number.isFinite(requested) && requested > 0 ? Math.min(200, Math.trunc(requested)) : 50
    const entries = (botState.botAudit ?? [])
      .filter((entry) => (
        (entry.actorHostId === hostId && entry.actorBotId === botId) ||
        (entry.targetHostId === hostId && entry.targetBotId === botId)
      ))
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
      .slice(0, limit)
    json(response, 200, { entries })
    return
  }

  const botMatch = rest.match(/^\/bots\/([^/]+)(\/chats(?:\/(?:home|fresh))?)?$/)
  if (botMatch !== null) {
    const botId = decodeURIComponent(botMatch[1])
    const tail = botMatch[2] ?? ''
    const bot = botFor(botId)
    if (bot === null) {
      json(response, 404, { error: { code: 'bot_not_found', message: 'bot not found' } })
      return
    }
    if (tail === '' && method === 'GET') {
      json(response, 200, { bot })
      return
    }
    if (tail === '' && method === 'PATCH') {
      const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
      const nextHarness = body.harness !== undefined ? String(body.harness).trim() : bot.harness
      const harnessChanged = nextHarness !== bot.harness
      if (body.harness !== undefined) body.harness = nextHarness
      if (body.providerId !== undefined && body.providerId !== '') {
        const providerError = botProviderError(nextHarness, body.providerId)
        if (providerError !== null) {
          json(response, 400, { error: { code: 'provider_invalid', message: providerError } })
          return
        }
      } else if (harnessChanged && body.providerId === undefined && bot.providerId !== '') {
        const providerError = botProviderError(nextHarness, bot.providerId)
        if (providerError !== null) {
          json(response, 400, { error: { code: 'provider_invalid', message: providerError } })
          return
        }
      }
      if (harnessChanged) {
        const active = activeBotChats(botId)
        if (active.some((chat) => chat.state === 'starting')) {
          json(response, 409, { error: {
            code: 'session_starting',
            message: 'a chat is still starting; wait for it to finish or stop it, then try again',
          } })
          return
        }
        if (active.length > 0 && body.confirmHarnessSwitch !== true) {
          json(response, 409, { error: {
            code: 'bot_harness_switch_required',
            message: 'this bot has an active chat; confirm switching the agent to archive it and start a new chat',
          } })
          return
        }
        if (active.length > 0) {
          archiveBotChats(botId)
          for (const key of [
            'name', 'role', 'avatarShape', 'avatarColor', 'avatarSprite', 'avatarAccent',
            'harness', 'providerId', 'permissionMode', 'model', 'instructions', 'workspacePath',
            'coordinatorApprovals', 'manageBots',
          ]) {
            if (body[key] !== undefined) bot[key] = body[key]
          }
          bot.updatedAt = now()
          syncBotIdentityToGroups(bot)
          const session = createBotHomeChat(botId, bot)
          json(response, 200, { bot, session })
          return
        }
      }
      for (const key of [
        'name', 'role', 'avatarShape', 'avatarColor', 'avatarSprite', 'avatarAccent', 'harness', 'providerId',
        'permissionMode', 'model', 'instructions', 'workspacePath', 'coordinatorApprovals', 'manageBots',
      ]) {
        if (body[key] !== undefined) bot[key] = body[key]
      }
      bot.updatedAt = now()
      syncBotIdentityToGroups(bot)
      json(response, 200, { bot })
      return
    }
    if (tail === '' && method === 'DELETE') {
      botState.bots = botState.bots.filter((entry) => entry.id !== botId)
      botState.sessions = botState.sessions.filter((entry) => entry.botId !== botId)
      delete botState.chatsByBot[botId]
      delete botState.workersByBot[botId]
      json(response, 200, { deleted: true })
      return
    }
    if (tail === '/chats' && method === 'GET') {
      json(response, 200, { sessions: activeBotChats(botId), truncated: false })
      return
    }
    if (tail === '/chats/home' && method === 'POST') {
      const chats = botState.chatsByBot[botId]
      let home = activeBotChats(botId).find((entry) => entry.botHome === true)
      if (home === undefined) {
        botState.seq += 1
        home = makeBotSession(`ses_bot_${botId}_home_${botState.seq}`, bot, true, 'live', bot.name)
        chats.unshift(home)
        botState.sessions.push(home)
      }
      json(response, 200, { session: home, warnings: null })
      return
    }
    if (tail === '/chats/fresh' && method === 'POST') {
      const active = activeBotChats(botId)
      if (active.some((chat) => chat.state === 'starting')) {
        json(response, 409, { error: {
          code: 'session_starting',
          message: 'a chat is still starting; wait for it to finish or stop it, then try again',
        } })
        return
      }
      if (bot.providerId !== '') {
        const providerError = botProviderError(bot.harness, bot.providerId)
        if (providerError !== null) {
          json(response, 400, { error: { code: 'provider_invalid', message: providerError } })
          return
        }
      }
      archiveBotChats(botId)
      const fresh = createBotHomeChat(botId, bot)
      json(response, 200, { session: fresh, warnings: null })
      return
    }
  }

  if (rest === '/sessions' && method === 'GET') {
    const worktreeId = url.searchParams.get('worktreeId')
    if (worktreeId !== null && worktreeId !== '') {
      const sessions = state.sessions.filter((entry) => entry.worktreeId === worktreeId)
      const nav = state.workerNav
      if (nav?.session?.worktreeId === worktreeId && !sessions.some((entry) => entry.id === nav.session.id)) {
        sessions.push(nav.session)
      }
      json(response, 200, { sessions, truncated: false })
      return
    }
    json(response, 200, { sessions: state.sessions, truncated: false })
    return
  }

  const sessionMatch = rest.match(/^\/sessions\/([^/]+)(\/.*)?$/)
  if (sessionMatch !== null) {
    const sessionId = decodeURIComponent(sessionMatch[1])
    const tail = sessionMatch[2] ?? ''
    const session = sessionFor(sessionId)

    if (tail === '' && method === 'GET') {
      if (session === null) return json(response, 404, { error: { code: 'session_not_found', message: 'missing' } })
      json(response, 200, { session })
      return
    }
    if (tail === '' && method === 'PATCH') {
      const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
      if (session !== null) {
        if (typeof body.title === 'string') session.title = body.title
        if (typeof body.permissionMode === 'string') session.permissionMode = body.permissionMode
        if (typeof body.state === 'string') session.state = body.state
        if (body.error !== undefined) session.error = body.error
        if (typeof body.resumeAvailable === 'boolean') session.resumeAvailable = body.resumeAvailable
        session.updatedAt = now()
      }
      json(response, 200, { session })
      return
    }
    if (tail === '/chat/history' && method === 'GET') {
      if (botSessionFor(sessionId) !== null) {
        const history = botState.histories[sessionId] ?? {}
        json(response, 200, {
          turns: history.turns ?? [],
          items: history.items ?? [],
          requests: history.requests ?? [],
          streaming: null,
          hasMore: false,
          supportsTaskStop: true,
        })
        return
      }
      if (state.failHistory > 0) {
        state.failHistory -= 1
        json(response, 500, { error: { code: 'internal', message: 'fixture history failure' } })
        return
      }
      json(response, 200, {
        turns: state.turns, items: state.items, requests: state.requests,
        streaming: null, hasMore: Boolean(state.hasMore),
        supportsTaskStop: state.supportsTaskStop !== false,
      })
      return
    }
    const subagentHistoryMatch = tail.match(/^\/chat\/subagents\/([^/]+)\/history$/)
    if (subagentHistoryMatch !== null && method === 'GET') {
      const agentId = decodeURIComponent(subagentHistoryMatch[1])
      const isBotSeat = botSessionFor(sessionId) !== null || botState.histories[sessionId] !== undefined
      const items = isBotSeat
        ? (botState.subagentHistories?.[sessionId]?.[agentId] ?? [])
        : (state.subagentTranscripts?.[agentId] ?? [])
      json(response, 200, { items, hasMore: false })
      return
    }
    if (tail === '/background-tasks/stop' && method === 'POST') {
      const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
      const taskId = typeof body.taskId === 'string' ? body.taskId : ''
      const isBotSeat = botSessionFor(sessionId) !== null || botState.histories[sessionId] !== undefined
      if (isBotSeat) {
        botState.stoppedTaskIds ??= []
        botState.stoppedTaskIds.push(taskId)
        const history = botState.histories[sessionId]
        for (const item of history?.items ?? []) {
          if (item.kind !== 'background_task.updated') continue
          const task = item.payload ?? {}
          const activeTask = ['working', 'monitoring', 'waiting', 'blocked'].includes(task.state)
          if (!activeTask) continue
          if (taskId !== '' && task.id !== taskId && task.taskId !== taskId) continue
          const stopped = { ...task, state: 'done', stopped: true, settledAt: Date.now() }
          item.payload = stopped
          emit(sessionId, 'background_task.updated', stopped, item.turnId ?? '', true)
        }
      } else {
        state.stoppedTaskIds.push(taskId)
      }
      json(response, 200, { ok: true })
      return
    }
    if (tail === '/queue' && method === 'GET') {
      json(response, 200, {
        queue: queuePayload(),
        ...(state.queuePause === null ? {} : { pause: state.queuePause }),
      })
      return
    }
    if (tail === '/queue' && method === 'POST') {
      const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
      const queueId = enqueuePrompt(sessionId, body.text ?? '', body.attachments ?? [])
      json(response, 200, { queueId })
      return
    }
    if (tail === '/queue/resume' && method === 'POST') {
      state.queuePause = null
      let started = false
      const head = activeTurn() === null ? state.queue.shift() : undefined
      if (head !== undefined) {
        started = true
        simulateTurn(sessionId, head.text, head.attachments)
      }
      emitQueue(sessionId)
      json(response, 200, { started })
      return
    }
    const queueMatch = tail.match(/^\/queue\/([^/]+)(\/steer|\/send)?$/)
    if (queueMatch !== null) {
      const queueId = decodeURIComponent(queueMatch[1])
      const item = state.queue.find((entry) => entry.queueId === queueId)
      if (queueMatch[2] === '/steer' && method === 'POST') {
        state.queue = state.queue.filter((entry) => entry.queueId !== queueId)
        if (item !== undefined) emit(sessionId, 'message.delta', { text: `Steered: ${item.text}` }, activeTurn()?.turnId ?? state.turns.at(-1)?.turnId ?? 'trn_default')
        emitQueue(sessionId)
        json(response, 200, { ok: true })
        return
      }
      if (queueMatch[2] === '/send' && method === 'POST') {
        state.queue = state.queue.filter((entry) => entry.queueId !== queueId)
        state.queuePause = null
        const turnId = simulateTurn(sessionId, item?.text ?? '', item?.attachments ?? [])
        emitQueue(sessionId)
        json(response, 200, { turnId })
        return
      }
      if (method === 'PATCH') {
        const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
        if (item !== undefined) item.text = body.text ?? item.text
        emitQueue(sessionId)
        json(response, 200, { ok: true })
        return
      }
      if (method === 'DELETE') {
        state.queue = state.queue.filter((entry) => entry.queueId !== queueId)
        emitQueue(sessionId)
        json(response, 200, { ok: true })
        return
      }
    }
    if (tail === '/prompt' && method === 'POST') {
      const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
      if (body.delivery === 'queue-if-active' && activeTurn() !== null) {
        const queueId = enqueuePrompt(sessionId, body.text ?? '', body.attachments ?? [])
        json(response, 200, { queued: true, queueId })
        return
      }
      const turnId = simulateTurn(sessionId, body.text ?? '', body.attachments ?? [])
      json(response, 200, { turnId })
      return
    }
    if (tail === '/steer' && method === 'POST') {
      const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
      emit(sessionId, 'message.delta', { text: `Steered: ${body.text ?? ''}` }, state.turns.at(-1)?.turnId ?? 'trn_default')
      json(response, 200, { ok: true })
      return
    }
    const cancelMatch = tail.match(/^\/turns\/([^/]+)\/cancel$/)
    if (cancelMatch !== null && method === 'POST') {
      const turnId = decodeURIComponent(cancelMatch[1])
      const turn = state.turns.find((entry) => entry.turnId === turnId)
      if (turn !== undefined) turn.state = 'cancelled'
      emit(sessionId, 'turn.cancelled', {}, turnId)
      json(response, 200, { ok: true })
      return
    }
    if (tail === '/permissions' && method === 'POST') {
      const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
      const pending = state.requests.find((entry) => entry.requestId === body.requestId)
      if (pending !== undefined) {
        pending.state = 'answered'
        pending.response = { decision: body.decision }
        pending.resolvedAt = now()
      }
      emit(sessionId, 'permission.resolved', { requestId: body.requestId, decision: body.decision })
      json(response, 200, { ok: true })
      return
    }
    if (tail === '/questions' && method === 'POST') {
      const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
      const pending = state.requests.find((entry) => entry.requestId === body.requestId)
      if (pending !== undefined) {
        pending.state = 'answered'
        pending.response = { answers: body.answers }
        pending.resolvedAt = now()
      }
      emit(sessionId, 'question.resolved', { requestId: body.requestId, answers: body.answers })
      json(response, 200, { ok: true })
      return
    }
    if (tail === '/stop' && method === 'POST') {
      if (session === null) return json(response, 404, { error: { code: 'session_not_found', message: 'missing' } })
      session.state = 'exited'
      session.exitRequested = true
      session.error = null
      session.updatedAt = now()
      if (session.activity !== undefined) {
        session.activity = { ...session.activity, state: 'unknown', attentionKind: null, unread: false }
      }
      json(response, 200, { session })
      return
    }
    if (tail === '/resume' && method === 'POST') {
      if (session === null) return json(response, 404, { error: { code: 'session_not_found', message: 'missing' } })
      session.state = 'live'
      session.exitRequested = false
      session.error = null
      session.updatedAt = now()
      if (session.activity !== undefined) {
        session.activity = { ...session.activity, state: 'idle', attentionKind: null, unread: false }
      }
      json(response, 200, { session, warnings: null })
      return
    }
    if (tail === '/attachments' && method === 'GET') {
      if (botSessionFor(sessionId) !== null) {
        json(response, 200, { attachments: [] })
        return
      }
      json(response, 200, { attachments: state.attachments })
      return
    }
    if (tail === '/attachments' && method === 'POST') {
      const data = await readBody(request)
      const attachment = {
        attachmentId: `att_${state.attachments.length + 1}_${Date.now()}`,
        name: url.searchParams.get('name') ?? 'attachment',
        mime: request.headers['content-type'] ?? 'application/octet-stream',
        size: data.length, createdAt: now(),
      }
      state.attachments.push(attachment)
      json(response, 200, { attachment })
      return
    }
    const attachmentPreviewMatch = tail.match(/^\/attachments\/([^/]+)\/preview$/)
    if (attachmentPreviewMatch !== null && method === 'GET') {
      const attachment = [...state.attachments, ...state.sentAttachments].find(
        (entry) => entry.attachmentId === decodeURIComponent(attachmentPreviewMatch[1]),
      )
      if (attachment === undefined) {
        json(response, 404, { error: { code: 'chat_attachment_not_found', message: 'not found' } })
        return
      }
      // A real 1x1 PNG so restored thumbnails exercise the actual image path.
      const data = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      )
      response.writeHead(200, {
        'Content-Type': attachment.mime || 'image/png',
        'Cache-Control': 'private, no-store',
        'Content-Length': data.length,
      })
      response.end(data)
      return
    }
    const attachmentMatch = tail.match(/^\/attachments\/([^/]+)$/)
    if (attachmentMatch !== null && method === 'DELETE') {
      state.attachments = state.attachments.filter(
        (entry) => entry.attachmentId !== decodeURIComponent(attachmentMatch[1]),
      )
      json(response, 200, { ok: true })
      return
    }
    if (tail === '/commands' && method === 'GET') {
      json(response, 200, { commands: state.commands })
      return
    }
    if (tail === '/staged-files' && method === 'POST') {
      const data = await readBody(request)
      const name = url.searchParams.get('name') ?? 'file'
      json(response, 200, { path: `.icode/drops/${name}`, name, size: data.length })
      return
    }
    if (tail === '/handoff/terminal' && method === 'POST') {
      const terminal = {
        ...baseSession('ses_terminal_e2e'), title: session?.title ?? 'E2E chat', kind: 'terminal',
      }
      state.sessions.push(terminal)
      json(response, 200, { session: terminal, warnings: null })
      return
    }
  }

  const gitMatch = rest.match(/^\/worktrees\/([^/]+)\/git\/(status|diff|operationState|remotes|applyPatch)$/)
  if (gitMatch !== null && method === 'POST') {
    const action = gitMatch[2]
    const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
    if (action === 'status') {
      json(response, 200, state.gitStatus)
      return
    }
    if (action === 'diff') {
      const path = body.path ?? ''
      const patch = state.gitDiffs?.[path] ?? ''
      json(response, 200, { patch, truncated: false, additions: 2, deletions: 0 })
      return
    }
    if (action === 'operationState') {
      json(response, 200, { operation: '' })
      return
    }
    if (action === 'remotes') {
      json(response, 200, { remotes: [] })
      return
    }
    if (action === 'applyPatch') {
      json(response, 200, { path: body.path ?? '', mode: body.mode ?? 'stage' })
      return
    }
  }

  const reviewMatch = rest.match(/^\/worktrees\/([^/]+)\/review(\/.*)?$/)
  if (reviewMatch !== null) {
    const tail = reviewMatch[2] ?? ''
    const bodyText = method === 'GET' || method === 'DELETE' ? '' : (await readBody(request)).toString('utf8')
    const body = bodyText === '' ? {} : JSON.parse(bodyText)
    if (tail === '' && method === 'GET') {
      json(response, 200, { threads: state.reviewThreads, views: state.reviewViews })
      return
    }
    if (tail === '/threads' && method === 'POST') {
      state.reviewSeq += 1
      const stamp = Date.now()
      const thread = {
        id: `rvt_e2e_${state.reviewSeq}`,
        worktreeId: reviewMatch[1],
        filePath: body.filePath,
        ...(body.oldPath !== undefined ? { oldPath: body.oldPath } : {}),
        side: body.side ?? 'new',
        line: body.line,
        excerpt: body.excerpt ?? '',
        scope: body.scope ?? 'unstaged',
        comments: [{
          id: `rvc_e2e_${state.reviewSeq}`,
          body: body.body,
          createdAt: stamp,
          updatedAt: stamp,
        }],
        createdAt: stamp,
        updatedAt: stamp,
      }
      state.reviewThreads.push(thread)
      json(response, 200, { thread })
      return
    }
    const threadMatch = tail.match(/^\/threads\/([^/]+)(\/comments(?:\/([^/]+))?)?$/)
    if (threadMatch !== null) {
      const thread = state.reviewThreads.find((entry) => entry.id === decodeURIComponent(threadMatch[1]))
      if (thread === undefined) {
        json(response, 404, { error: { code: 'not_found', message: 'thread not found' } })
        return
      }
      const commentId = threadMatch[3] === undefined ? undefined : decodeURIComponent(threadMatch[3])
      if (commentId === undefined && tail.endsWith('/comments') && method === 'POST') {
        const stamp = Date.now()
        thread.comments.push({
          id: `rvc_e2e_${state.reviewSeq}_${thread.comments.length + 1}`,
          body: body.body,
          createdAt: stamp,
          updatedAt: stamp,
        })
        thread.updatedAt = stamp
        json(response, 200, { thread })
        return
      }
      if (commentId !== undefined && method === 'PATCH') {
        const comment = thread.comments.find((entry) => entry.id === commentId)
        if (comment === undefined) {
          json(response, 404, { error: { code: 'not_found', message: 'comment not found' } })
          return
        }
        comment.body = body.body ?? comment.body
        comment.updatedAt = Date.now()
        json(response, 200, { thread })
        return
      }
      if (commentId === undefined && method === 'PATCH') {
        if (body.resolved === true) thread.resolvedAt = Date.now()
        else if (body.resolved === false) delete thread.resolvedAt
        thread.updatedAt = Date.now()
        json(response, 200, { thread })
        return
      }
      if (commentId === undefined && method === 'DELETE') {
        state.reviewThreads = state.reviewThreads.filter((entry) => entry.id !== thread.id)
        json(response, 200, { deleted: true })
        return
      }
    }
    if (tail === '/mark-sent' && method === 'POST') {
      const ids = new Set(body.commentIds ?? [])
      const stamp = Date.now()
      const touched = new Map()
      for (const thread of state.reviewThreads) {
        for (const comment of thread.comments) {
          if (!ids.has(comment.id)) continue
          comment.sentAt = stamp
          comment.sentToSessionId = body.sessionId
          comment.sentToLabel = body.label
          touched.set(thread.id, thread)
        }
      }
      json(response, 200, { threads: [...touched.values()] })
      return
    }
    if (tail === '/views' && method === 'POST') {
      state.reviewViews = state.reviewViews.filter((view) =>
        !(view.filePath === body.filePath && view.diffHash === body.diffHash))
      if (body.viewed === true) {
        state.reviewViews.push({ filePath: body.filePath, diffHash: body.diffHash, viewedAt: Date.now() })
      }
      json(response, 200, { views: state.reviewViews })
      return
    }
  }

  const indexMatch = rest.match(/^\/worktrees\/([^/]+)\/file-index$/)
  if (indexMatch !== null && method === 'GET') {
    const paths = [
      ...(state.files ?? []).filter((entry) => entry.kind === 'file').map((entry) => entry.path),
      ...Object.values(state.fileTree ?? {})
        .flat()
        .filter((entry) => entry.kind === 'file')
        .map((entry) => entry.path),
    ]
    json(response, 200, { paths, truncated: false, builtAt: Date.now() })
    return
  }

  const filesMatch = rest.match(/^\/worktrees\/([^/]+)\/files$/)
  if (filesMatch !== null && method === 'GET') {
    const requested = url.searchParams.get('path') ?? ''
    json(response, 200, {
      path: requested,
      entries: requested === '' ? state.files : (state.fileTree?.[requested] ?? []),
      truncated: false,
    })
    return
  }

  json(response, 404, { error: { code: 'not_found', message: `${method} ${path}` } })
})

server.on('upgrade', (request, socket, head) => {
  handleGroupUpgrade(request, socket, head)
})

server.listen(PORT, HOST, () => {
  console.log(`chat e2e fixture listening on http://${HOST}:${PORT}`)
})
