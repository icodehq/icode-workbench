import { createServer } from 'node:http'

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

function makeBot(id, name, role, shape, color, permissionMode) {
  return {
    id, name, role, avatarShape: shape, avatarColor: color, harness: 'claude', providerId: '',
    permissionMode, model: '', instructions: '',
    workspacePath: `${BOT_WORKSPACE_ROOT}/${id}`, workspaceManaged: true,
    coordinatorApprovals: false,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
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
    seq: 0,
  }
}

let botState = freshBotState()

function botFor(id) {
  return botState.bots.find((entry) => entry.id === id) ?? null
}

function botSessionFor(id) {
  return botState.sessions.find((entry) => entry.id === id) ?? null
}

function botChats(botId) {
  return botState.chatsByBot[botId] ?? []
}

function activeBotChats(botId) {
  return botChats(botId).filter((entry) => entry.archived !== true)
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
    for (const [key, value] of Object.entries(override)) {
      if (key in state) state[key] = value
    }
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
    if (override.botFiles !== undefined) {
      botState.botFiles = override.botFiles
    }
    if (override.botFileContents !== undefined) {
      botState.botFileContents = override.botFileContents
    }
    if (override.bots !== undefined) {
      botState.bots = override.bots
    }
    json(response, 200, { ok: true })
    return
  }

  if (path === '/v1/e2e/state' && method === 'GET') {
    json(response, 200, {
      session: state.session, sessions: state.sessions, turns: state.turns,
      items: state.items, requests: state.requests, queue: state.queue,
      attachments: state.attachments, stoppedTaskIds: state.stoppedTaskIds, seq,
      bots: botState.bots, workers: botState.workersByBot,
      botSessions: botState.sessions,
      lastWorkerRespond: botState.lastWorkerRespond,
      lastWorkerCleanup: botState.lastWorkerCleanup,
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
    json(response, 200, { hosts: [botState.host] })
    return
  }

  if (path === '/v1/providers' && method === 'GET') {
    json(response, 200, {
      providers: [{
        id: 'prov_e2e', harness: 'claude', name: 'E2E Provider',
        baseUrl: 'https://example.invalid', model: 'claude-sonnet-4-5',
        authStyle: '', hasKey: true,
      }],
    })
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
      ],
      truncated: false,
    })
    return
  }

  if (rest === '/bots' && method === 'GET') {
    json(response, 200, {
      bots: botState.bots,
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
        body.avatarColor ?? 'ink', body.permissionMode ?? 'ask'),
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
      for (const key of [
        'name', 'role', 'avatarShape', 'avatarColor', 'harness', 'providerId',
        'permissionMode', 'model', 'instructions', 'workspacePath', 'coordinatorApprovals',
      ]) {
        if (body[key] !== undefined) bot[key] = body[key]
      }
      bot.updatedAt = now()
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
      const chats = botState.chatsByBot[botId]
      for (const chat of activeBotChats(botId)) {
        chat.archived = true
        chat.state = 'exited'
        chat.exitRequested = true
        chat.updatedAt = now()
        if (chat.activity !== undefined) {
          chat.activity = { ...chat.activity, state: 'unknown', attentionKind: null, unread: false }
        }
      }
      botState.seq += 1
      const fresh = makeBotSession(
        `ses_bot_${botId}_home_${botState.seq}`, bot, true, 'live', bot.name,
      )
      chats.unshift(fresh)
      botState.sessions.push(fresh)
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
      json(response, 200, {
        items: state.subagentTranscripts?.[agentId] ?? [],
        hasMore: false,
      })
      return
    }
    if (tail === '/background-tasks/stop' && method === 'POST') {
      const body = JSON.parse((await readBody(request)).toString('utf8') || '{}')
      state.stoppedTaskIds.push(typeof body.taskId === 'string' ? body.taskId : '')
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
        if (item !== undefined) emit(sessionId, 'message.delta', { text: `Steered: ${item.text}` }, 'trn_default')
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

server.listen(PORT, HOST, () => {
  console.log(`chat e2e fixture listening on http://${HOST}:${PORT}`)
})
