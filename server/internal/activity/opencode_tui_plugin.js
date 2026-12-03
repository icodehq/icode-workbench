/* icode-opencode-status */
const MAX_TEXT = 4000
const MAX_CHILDREN = 32
const DEBOUNCE_MS = 50
const TIMEOUT_MS = 1500
const PLUGIN_ID = 'icode-opencode-status'
const TOKEN_HEADER = 'X-ICode-Activity-Token'

function identity() {
  const url = process.env.ICODE_ACTIVITY_URL || ''
  const token = process.env.ICODE_ACTIVITY_TOKEN || ''
  const sessionId = process.env.ICODE_SESSION_ID || ''
  const incarnationId = process.env.ICODE_SESSION_INCARNATION || ''
  if (!url || !token || !sessionId || !incarnationId) return null
  return { url, token, sessionId, incarnationId, sharedServer: process.argv.includes('serve') }
}

function trimText(value) {
  return typeof value === 'string' ? value.slice(0, MAX_TEXT) : null
}

function childLabel(value, fallback) {
  const text = typeof value === 'string' ? value.slice(0, 160) : ''
  return text.length > 0 ? text : fallback
}

function createReporter() {
  const id = identity()
  if (id === null || typeof fetch !== 'function') return null
  const state = { state: 'idle', prompt: null, message: null }
  let timer = null
  let inFlight = false
  let again = false
  let disposed = false
  let seq = 0

  function payload() {
    const next = {
      state: state.state,
      prompt: state.prompt,
      message: state.message,
      sentAt: Date.now(),
      seq: ++seq
    }
    if (state.kind) next.kind = state.kind
    if (state.toolName) next.toolName = state.toolName
    if (state.subagents) next.subagents = state.subagents
    if (id.sharedServer) next.sharedServer = true
    return next
  }

  function flush() {
    if (disposed) return
    if (inFlight) {
      again = true
      return
    }
    inFlight = true
    const body = JSON.stringify(payload())
    const options = {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TOKEN_HEADER]: id.token },
      body
    }
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) {
      options.signal = AbortSignal.timeout(TIMEOUT_MS)
    }
    Promise.resolve(fetch(id.url + '/v1/activity/plugin', options))
      .catch(() => undefined)
      .finally(() => {
        inFlight = false
        if (again) {
          again = false
          flush()
        }
      })
  }

  const api = {
    update(patch) {
      if (disposed) return
      Object.assign(state, patch)
      if (patch.kind === null) delete state.kind
      if (timer === null) {
        timer = setTimeout(() => {
          timer = null
          flush()
        }, DEBOUNCE_MS)
        if (timer.unref) timer.unref()
      }
    },
    dispose() {
      disposed = true
      if (timer !== null) clearTimeout(timer)
      timer = null
    }
  }
  api.update({ state: 'idle' })
  return api
}

function createLifecycleReporter() {
  const reporter = createReporter()
  if (reporter === null) return null
  const children = new Map()
  const roles = new Map()
  let root = null
  let rootEnded = false

  function activeChildren() {
    return [...children.values()].filter((child) => child.state === 'working' || child.state === 'waiting')
  }
  function snapshot() {
    return [...children.values()].slice(0, MAX_CHILDREN)
  }
  function publishChildren() {
    reporter.update({ subagents: snapshot() })
  }
  function setChild(sessionID, patch) {
    if (!sessionID) return
    const current = children.get(sessionID) || {
      id: sessionID,
      label: childLabel(null, sessionID.slice(0, 12)),
      state: 'idle',
      toolName: null
    }
    Object.assign(current, patch)
    if (patch.kind === null) delete current.kind
    children.set(sessionID, current)
    publishChildren()
  }
  function retireChild(sessionID) {
    if (!sessionID) return
    children.delete(sessionID)
    publishChildren()
    if (rootEnded && activeChildren().length === 0) {
      reporter.update({ state: 'done', kind: null, toolName: null })
    }
  }
  function setRoot(sessionID) {
    if (root === null && sessionID) root = sessionID
  }

  function onEvent(event) {
    if (!event || typeof event.type !== 'string') return
    const properties = event.properties || {}
    const info = properties.info
    if (event.type === 'session.created') {
      const sessionID = (info && info.id) || properties.sessionID
      if (!sessionID) return
      if ((info && info.parentID) || properties.parentID) {
        setChild(sessionID, {
          label: childLabel((info && (info.title || info.slug)), sessionID.slice(0, 12)),
          state: 'idle',
          toolName: null
        })
        return
      }
      setRoot(sessionID)
      rootEnded = false
      children.clear()
      reporter.update({ state: 'idle', kind: null, toolName: null, prompt: null, message: null, subagents: [] })
      return
    }
    if (event.type === 'session.deleted') {
      const sessionID = (info && info.id) || properties.sessionID
      if (sessionID) retireChild(sessionID)
      return
    }

    const sessionID = properties.sessionID || (info && info.sessionID) || (properties.part && properties.part.sessionID) || null
    if (sessionID && children.has(sessionID)) {
      if (event.type === 'session.status') {
        const type = properties.status && properties.status.type
        if (type === 'busy' || type === 'retry') setChild(sessionID, { state: 'working', kind: null })
        else if (type === 'idle') retireChild(sessionID)
      } else if (event.type === 'session.idle') {
        retireChild(sessionID)
      } else if (event.type === 'permission.asked') {
        setChild(sessionID, { state: 'waiting', kind: 'permission', toolName: properties.permission || null })
      } else if (event.type === 'permission.replied') {
        setChild(sessionID, { state: 'working', kind: null })
      } else if (event.type === 'question.asked') {
        setChild(sessionID, { state: 'waiting', kind: 'question', toolName: 'AskUserQuestion' })
      } else if (event.type === 'question.replied' || event.type === 'question.rejected') {
        setChild(sessionID, { state: 'working', kind: null })
      } else if (event.type === 'session.error') {
        retireChild(sessionID)
      }
      return
    }
    if (!sessionID) return
    if (root !== null && sessionID !== root) return
    setRoot(sessionID)

    if (event.type === 'session.status') {
      const type = properties.status && properties.status.type
      if (type === 'busy' || type === 'retry') {
        rootEnded = false
        reporter.update({ state: 'working', kind: null, toolName: null })
      } else if (type === 'idle') {
        rootEnded = true
        reporter.update({ state: activeChildren().length > 0 ? 'working' : 'idle' })
      }
      return
    }
    if (event.type === 'session.idle') {
      rootEnded = true
      reporter.update({ state: activeChildren().length > 0 ? 'working' : 'done', kind: null, toolName: null })
      return
    }
    if (event.type === 'session.error') {
      reporter.update({ state: 'error', kind: null, toolName: null })
      return
    }
    if (event.type === 'permission.asked') {
      reporter.update({
        state: 'waiting',
        kind: 'permission',
        toolName: typeof properties.permission === 'string' ? properties.permission : null
      })
      return
    }
    if (event.type === 'permission.replied') {
      reporter.update({ state: 'working', kind: null, toolName: null })
      return
    }
    if (event.type === 'question.asked') {
      reporter.update({ state: 'waiting', kind: 'question', toolName: 'AskUserQuestion' })
      return
    }
    if (event.type === 'question.replied' || event.type === 'question.rejected') {
      reporter.update({ state: 'working', kind: null, toolName: null })
      return
    }
    if (event.type === 'message.updated') {
      if (info && info.id && info.role) roles.set(info.id, info.role)
      return
    }
    if (event.type === 'message.part.updated') {
      const part = properties.part
      if (!part || part.type !== 'text' || !part.text || part.synthetic === true) return
      const role = roles.get(part.messageID)
      if (role === 'user') reporter.update({ prompt: trimText(part.text) })
      else if (role === 'assistant') reporter.update({ message: trimText(part.text) })
      return
    }
    if (event.type === 'session.next.prompt.admitted') {
      const prompt = properties.prompt && properties.prompt.text
      if (typeof prompt === 'string' && prompt.length > 0) {
        reporter.update({ prompt: trimText(prompt), state: 'working', kind: null })
      }
      return
    }
    if (event.type === 'session.next.text.ended' || event.type === 'session.text.ended') {
      if (typeof properties.text === 'string' && properties.text.length > 0) {
        reporter.update({ message: trimText(properties.text) })
      }
      return
    }
    if (event.type === 'session.inbox.enqueued') {
      const item = properties.item
      if (item && item.type === 'user' && item.payload && typeof item.payload.text === 'string') {
        reporter.update({ prompt: trimText(item.payload.text), state: 'working', kind: null })
      }
    }
  }
  return { onEvent, dispose: () => reporter.dispose() }
}

function translateV2(type, data) {
  const properties = data || {}
  if (type === 'session.created') {
    return {
      type,
      properties: {
        ...properties,
        info: properties.info || { id: properties.sessionID, parentID: properties.parentID }
      }
    }
  }
  if (type === 'session.execution.started') {
    return { type: 'session.status', properties: { ...properties, status: { type: 'busy' } } }
  }
  if (type === 'session.execution.succeeded') return { type: 'session.idle', properties }
  if (type === 'session.execution.interrupted') {
    return { type: 'session.status', properties: { ...properties, status: { type: 'idle' } } }
  }
  if (type === 'session.execution.failed') return { type: 'session.error', properties }
  if (type === 'permission.v2.asked') {
    return { type: 'permission.asked', properties: { ...properties, permission: properties.action } }
  }
  if (type === 'permission.v2.replied') return { type: 'permission.replied', properties }
  if (type === 'question.v2.asked') return { type: 'question.asked', properties }
  if (type === 'question.v2.replied') return { type: 'question.replied', properties }
  if (type === 'question.v2.rejected') return { type: 'question.rejected', properties }
  if (type === 'form.created') {
    return { type: 'question.asked', properties: { ...properties, ...(properties.form || {}) } }
  }
  if (type === 'form.replied') return { type: 'question.replied', properties }
  if (type === 'form.cancelled') return { type: 'question.rejected', properties }
  if (
    type === 'session.next.step.started' ||
    type === 'session.next.step.failed' ||
    type === 'session.next.tool.called' ||
    type === 'session.next.tool.progress' ||
    type === 'session.next.tool.failed' ||
    type === 'session.next.tool.success' ||
    type === 'session.next.retried'
  ) {
    return { type: 'session.status', properties: { ...properties, status: { type: 'busy' } } }
  }
  if (type === 'session.next.text.ended' || type === 'session.text.ended') {
    return { type, properties }
  }
  if (type === 'session.next.prompt.admitted' || type === 'session.inbox.enqueued') {
    return { type, properties }
  }
  return { type, properties }
}

async function setupV2(ctx) {
  if (!ctx || typeof ctx.event?.subscribe !== 'function') return async () => {}
  const reporter = createLifecycleReporter()
  if (reporter === null) return async () => {}
  const controller = new AbortController()
  const consuming = (async () => {
    try {
      for await (const input of ctx.event.subscribe({ signal: controller.signal })) {
        if (controller.signal.aborted) break
        reporter.onEvent(translateV2(input?.type, input?.data))
      }
    } catch {
      // A status plugin must never fail the agent run.
    }
  })()
  return async () => {
    controller.abort()
    await consuming
    reporter.dispose()
  }
}

export async function ICodeOpenCodeStatus(_ctx) {
  const reporter = createLifecycleReporter()
  return {
    event: async ({ event }) => {
      try {
        if (reporter !== null) reporter.onEvent(event)
      } catch {
        // ignore
      }
    },
    dispose: async () => {
      try {
        if (reporter !== null) reporter.dispose()
      } catch {
        // ignore
      }
    }
  }
}

const TUI_EVENT_TYPES = [
  'session.created',
  'session.deleted',
  'session.status',
  'session.idle',
  'session.error',
  'permission.asked',
  'permission.replied',
  'permission.v2.asked',
  'permission.v2.replied',
  'question.asked',
  'question.replied',
  'question.rejected',
  'question.v2.asked',
  'question.v2.replied',
  'question.v2.rejected',
  'message.updated',
  'message.part.updated',
  'session.next.prompt.admitted',
  'session.next.text.ended',
  'session.text.ended',
  'session.next.tool.called',
  'session.next.tool.progress',
  'session.next.tool.failed',
  'session.next.tool.success',
  'session.next.step.started',
  'session.next.step.failed',
  'session.next.step.ended',
  'session.next.retried',
  'session.inbox.enqueued'
]

async function setupTui(api) {
  if (!api || typeof api.event?.on !== 'function') return
  const reporter = createLifecycleReporter()
  if (reporter === null) return
  const unsubscribers = []
  for (const type of TUI_EVENT_TYPES) {
    try {
      const unsubscribe = api.event.on(type, (input) => {
        try {
          if (!input || typeof input.type !== 'string') return
          reporter.onEvent(translateV2(input.type, input.properties || input.data))
        } catch {
          // A status plugin must never fail the agent run.
        }
      })
      if (typeof unsubscribe === 'function') unsubscribers.push(unsubscribe)
    } catch {
      // Older TUI builds may not expose every event type.
    }
  }
  api.lifecycle?.onDispose?.(() => {
    for (const unsubscribe of unsubscribers) {
      try {
        unsubscribe()
      } catch {
        // ignore
      }
    }
    reporter.dispose()
  })
}

export default { id: PLUGIN_ID + '-tui', tui: setupTui }
