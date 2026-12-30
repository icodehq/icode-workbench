import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Long nested directory used by the chat-file-paths verification scenario. */
export const FILE_PATHS_LONG_DIR = 'packages/workbench/client/src/features/chat/transcript/components/rows/editors/very-long-directory-name/another-long-directory-name/deeply-nested-directory-segment-alpha/deeply-nested-directory-segment-beta/deeply-nested-directory-segment-gamma'

/**
 * Deterministic Anthropic-compatible provider used by the real-Electron Chat
 * UI verification run. The real Claude Code CLI (spawned by the real
 * icode-bridge adapter) speaks the real SDK/stream-json protocol to this
 * server; no events are injected into the frontend or host stores.
 *
 * Prompts carry a `[[scenario]]` marker at the end (the UI can send plain
 * language prompts containing the same marker words) and the provider replies
 * with real assistant text / tool_use blocks so the CLI executes the real
 * tools and reports real results back through the bridge and host.
 */

function sse(res, send) {
  return {
    write(event, data) {
      send(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    },
  }
}

async function streamResponse(res, { blocks, delayMs = 0, initialDelayMs = 0, usage = {} }) {
  let aborted = false
  res.on('close', () => { if (!res.writableEnded) aborted = true })
  const write = (chunk) => {
    if (!aborted && !res.destroyed && !res.writableEnded) res.write(chunk)
  }
  if (initialDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, initialDelayMs))
  }
  if (aborted || res.destroyed || res.writableEnded) return
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  const out = sse(res, write)
  const inputTokens = usage.input_tokens ?? 1200
  const outputTokens = usage.output_tokens ?? 120
  out.write('message_start', {
    type: 'message_start',
    message: {
      id: 'msg_' + Math.random().toString(36).slice(2),
      type: 'message',
      role: 'assistant',
      model: 'record-model',
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: inputTokens, output_tokens: 1 },
    },
  })
  const wait = async () => {
    if (delayMs <= 0) return
    await new Promise((resolve) => setTimeout(resolve, delayMs))
  }
  let index = 0
  for (const block of blocks) {
    if (aborted || res.destroyed) return
    if (block.type === 'text') {
      out.write('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: { type: 'text', text: '' },
      })
      const chunks = block.stream ?? [block.text]
      for (const chunk of chunks) {
        await wait()
        if (chunk !== '') {
          out.write('content_block_delta', {
            type: 'content_block_delta',
            index,
            delta: { type: 'text_delta', text: chunk },
          })
        }
      }
      out.write('content_block_stop', { type: 'content_block_stop', index })
      index += 1
    } else if (block.type === 'thinking') {
      out.write('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: { type: 'thinking', thinking: '' },
      })
      for (const chunk of block.stream ?? [block.text]) {
        await wait()
        if (aborted || res.destroyed) return
        out.write('content_block_delta', {
          type: 'content_block_delta',
          index,
          delta: { type: 'thinking_delta', thinking: chunk },
        })
      }
      out.write('content_block_stop', { type: 'content_block_stop', index })
      index += 1
    } else if (block.type === 'tool_use') {
      out.write('content_block_start', {
        type: 'content_block_start',
        index,
        content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
      })
      await wait()
      if (aborted || res.destroyed) return
      out.write('content_block_delta', {
        type: 'content_block_delta',
        index,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input ?? {}) },
      })
      out.write('content_block_stop', { type: 'content_block_stop', index })
      index += 1
    }
  }
  if (aborted || res.destroyed) return
  const hasToolUse = blocks.some((block) => block.type === 'tool_use')
  out.write('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: hasToolUse ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: outputTokens },
  })
  out.write('message_stop', { type: 'message_stop' })
  res.end()
}

function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return ''
      if (entry.type === 'text' && typeof entry.text === 'string') return entry.text
      if (entry.type === 'tool_result') return contentText(entry.content)
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function lastUserMessage(body) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role === 'user') return message
  }
  return null
}

function lastUserTextBlocks(message) {
  if (!message) return []
  if (typeof message.content === 'string') return [message.content]
  if (!Array.isArray(message.content)) return []
  return message.content
    .filter((entry) => entry && entry.type === 'text' && typeof entry.text === 'string')
    .map((entry) => entry.text)
}

function toolResults(message) {
  if (!message || !Array.isArray(message.content)) return []
  return message.content
    .filter((entry) => entry && entry.type === 'tool_result')
    .map((entry) => ({
      toolUseId: typeof entry.tool_use_id === 'string' ? entry.tool_use_id : '',
      content: contentText(entry.content),
      isError: entry.is_error === true,
    }))
}

function toolUsesIn(body) {
  const seen = []
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    if (!Array.isArray(message?.content)) continue
    for (const entry of message.content) {
      if (entry && entry.type === 'tool_use' && typeof entry.id === 'string') seen.push(entry)
    }
  }
  return seen
}

function lastToolUseId(body) {
  const uses = toolUsesIn(body)
  return uses.length > 0 ? uses[uses.length - 1].id : ''
}

function userTexts(body) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  return messages
    .filter((message) => message?.role === 'user')
    .map((message) => contentText(message.content))
    .join('\n')
}

function latestUserText(body) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'user' || !Array.isArray(message.content)) continue
    const text = contentText(message.content)
    if (text !== '') return text
  }
  return ''
}

function scenarioMarkerInText(text) {
  const matches = [...text.matchAll(/\[\[scenario:([a-z0-9-]+)\]\]/gi)]
  return matches.length > 0 ? matches[matches.length - 1][1].toLowerCase() : ''
}

function isSubagentRequest(body, lastText) {
  if (!/AUDIT_SUBAGENT/.test(lastText)) return false
  return true
}

/**
 * @param {{ log?: (line: string, detail?: unknown) => void }} [options]
 */
export function startFakeProvider(options = {}) {
  const log = options.log ?? (() => {})
  const dumpDir = options.dumpDir ?? process.env.ICODE_FAKE_DUMP ?? ''
  if (dumpDir !== '') mkdirSync(dumpDir, { recursive: true })
  const requests = []
  const state = {
    permissionCalls: 0,
    requestCount: 0,
    repoRef: '',
  }

  async function handleMessages(body, res) {
    requests.push(body)
    if (dumpDir !== '') writeFileSync(join(dumpDir, `${String(requests.length).padStart(3, '0')}.json`), JSON.stringify(body, null, 2))
    const last = lastUserMessage(body)
    const results = toolResults(last)
    const lastBlocks = lastUserTextBlocks(last)
    const lastText = lastBlocks.join('\n')
    const marker = scenarioMarkerInText(lastText)
    const lastResult = results[results.length - 1]
    log('provider.request', {
      marker,
      results: results.map((entry) => entry.toolUseId),
      lastUser: lastText.slice(0, 140),
      lastRole: last?.role,
    })

    const continuationFor = async (toolUseId) => {
      if (toolUseId === 'toolu_read_main') {
        await streamResponse(res, {
          blocks: [{
            type: 'tool_use',
            id: 'toolu_edit_0',
            name: 'Write',
            input: {
              file_path: 'src/change-0.ts',
              content: 'export const change0 = 0\n',
            },
          }],
        })
        return true
      }
      if (/^toolu_edit_[0-4]$/.test(toolUseId)) {
        const next = Number(toolUseId.slice('toolu_edit_'.length)) + 1
        const isLast = next === 5
        await streamResponse(res, {
          blocks: [{
            type: 'tool_use',
            id: `toolu_edit_${String(next)}`,
            name: isLast ? 'Edit' : 'Write',
            input: isLast
              ? {
                  file_path: 'app.ts',
                  old_string: 'export const version = 1',
                  new_string: 'export const version = 2\n// polished chat surface',
                }
              : {
                  file_path: `src/change-${String(next)}.ts`,
                  content: `export const change${String(next)} = ${String(next)}\n`,
                },
          }],
        })
        return true
      }
      if (toolUseId === 'toolu_edit_5') {
        await streamResponse(res, {
          blocks: [
            { type: 'thinking', stream: ['Composed ', 'the change summary.'] },
            {
              type: 'text',
              stream: ['I updated ', 'the session ', 'surface and ', 'verified the diff.'],
            },
          ],
        })
        return true
      }
      if (toolUseId === 'toolu_subagent_step1') {
        await streamResponse(res, {
          blocks: [{
            type: 'text',
            stream: ['Started an ', 'audit subagent ', 'for the dock order.'],
          }],
          delayMs: 120,
        })
        return true
      }
      if (toolUseId === 'toolu_paths_read') {
        const repoDir = state.repoDir || '.'
        await streamResponse(res, {
          blocks: [{
            type: 'tool_use',
            id: 'toolu_paths_write',
            name: 'Write',
            input: {
              file_path: `${repoDir}/${FILE_PATHS_LONG_DIR}/ChatFileRow.tsx`,
              content: 'export const pathRow = 1\nexport const second = 2\n',
            },
          }],
        })
        return true
      }
      if (toolUseId === 'toolu_paths_write') {
        const repoDir = state.repoDir || '.'
        await streamResponse(res, {
          blocks: [{
            type: 'tool_use',
            id: 'toolu_paths_edit',
            name: 'Edit',
            input: {
              file_path: `${repoDir}/app.ts`,
              old_string: 'export const version = 1',
              new_string: 'export const version = 2\n// file path display',
            },
          }],
        })
        return true
      }
      if (toolUseId === 'toolu_paths_edit') {
        await streamResponse(res, {
          blocks: [
            { type: 'thinking', stream: ['Checked ', 'the edited ', 'file paths.'] },
            { type: 'text', stream: ['Updated ', 'the file ', 'paths.'] },
          ],
          delayMs: 80,
        })
        return true
      }
      if (toolUseId === 'toolu_paths_live_read') {
        await streamResponse(res, {
          blocks: [
            { type: 'thinking', stream: ['Read ', 'the active ', 'source file.'] },
            { type: 'text', stream: ['Checked ', 'the active ', 'file path.'] },
          ],
          delayMs: 80,
        })
        return true
      }
      if (toolUseId === 'toolu_permission_once') {
        await streamResponse(res, {
          blocks: [{ type: 'text', stream: ['Ran the ', 'approved ', 'command once.'] }],
          delayMs: 120,
        })
        return true
      }
      if (toolUseId === 'toolu_permission_session') {
        await streamResponse(res, {
          blocks: [{ type: 'text', stream: ['Command allowed ', 'for this session.'] }],
          delayMs: 120,
        })
        return true
      }
      if (toolUseId === 'toolu_permission_deny') {
        await streamResponse(res, {
          blocks: [{ type: 'text', stream: ['I did not run ', 'the denied command.'] }],
          delayMs: 120,
        })
        return true
      }
      if (toolUseId === 'toolu_background_step1') {
        await streamResponse(res, {
          blocks: [{
            type: 'tool_use',
            id: 'toolu_background_step2',
            name: 'Bash',
            input: {
              command: 'sleep 120',
              description: 'Watch release build',
              run_in_background: true,
            },
          }],
        })
        return true
      }
      if (toolUseId === 'toolu_background_step2') {
        await streamResponse(res, {
          blocks: [{
            type: 'text',
            stream: ['Started ', 'both background ', 'tasks.'],
          }],
          delayMs: 120,
        })
        return true
      }
      if (toolUseId === 'toolu_bot_worker') {
        await streamResponse(res, {
          blocks: [{
            type: 'text',
            stream: ['Dispatched ', 'a worker ', 'to fix login.'],
          }],
          delayMs: 120,
        })
        return true
      }
      if (toolUseId === 'toolu_active_edit') {
        const chunks = []
        for (let index = 0; index < 3; index += 1) {
          chunks.push('Edited ', 'src/active.ts ', 'and kept ', 'the turn running. ')
        }
        await streamResponse(res, {
          blocks: [{ type: 'text', stream: chunks }],
          delayMs: 650,
        })
        return true
      }
      return false
    }

    // Subagent child conversation: the real CLI spawns a nested API request
    // for the Agent/Task tool. Answer it independently of the parent marker.
    if (isSubagentRequest(body, lastText)) {
      if (!results.some((entry) => entry.toolUseId === 'toolu_read_audit')) {
        await streamResponse(res, {
          blocks: [{
            type: 'tool_use',
            id: 'toolu_read_audit',
            name: 'Read',
            input: { file_path: 'README.md' },
          }],
          delayMs: 150,
        })
        return
      }
      await streamResponse(res, {
        blocks: [{
          type: 'text',
          stream: ['AUDIT_SUBAGENT ', 'checked README ', 'and the dock order.'],
        }],
        delayMs: 100,
      })
      return
    }

    // Real Claude Code /compact sends a summarization prompt to the model.
    // Stream a short summary slowly so the live Compacting status is visible.
    if (/CRITICAL: Respond with TEXT ONLY|create a detailed summary of the conversation/i.test(lastText)) {
      await streamResponse(res, {
        blocks: [{
          type: 'text',
          stream: ['Compacted ', 'summary: ', 'chat UI ', 'polish ', 'completed ', 'with tests.'],
        }],
        delayMs: 420,
      })
      return
    }

    // Any tool result continuation uses the server-issued tool_use id so the
    // conversation can mix multiple scenarios without leaking markers.
    if (lastResult !== undefined) {
      if (await continuationFor(lastResult.toolUseId)) return
      await streamResponse(res, {
        blocks: [{ type: 'text', text: `Handled ${lastResult.toolUseId}.` }],
      })
      return
    }

    // Background-task notifications arrive as system-only model turns. Answer
    // them briefly so the CLI returns to idle before the next user prompt.
    if (/<task-notification>|\[SYSTEM NOTIFICATION|BACKGROUND_TASK_EVENT/.test(lastText)) {
      const audit = /Audit dock order|AUDIT_SUBAGENT/.test(JSON.stringify(body))
      await streamResponse(res, {
        blocks: [{
          type: 'text',
          stream: audit
            ? ['The audit ', 'finished: ', 'dock order ', 'and queue ', 'rules verified.']
            : ['Background ', 'task update ', 'received.'],
        }],
        delayMs: 80,
      })
      return
    }

    if (marker === 'done-turn' || marker === 'edit-rollup') {
      await streamResponse(res, {
        blocks: [
          { type: 'thinking', stream: ['Planning ', 'a small ', 'file change.'] },
          {
            type: 'tool_use',
            id: 'toolu_read_main',
            name: 'Read',
            input: { file_path: 'README.md' },
          },
        ],
        delayMs: 60,
      })
      return
    }
    if (marker === 'file-paths') {
      const repoDir = state.repoDir || '.'
      await streamResponse(res, {
        blocks: [{
          type: 'tool_use',
          id: 'toolu_paths_read',
          name: 'Read',
          input: { file_path: `${repoDir}/src/active.ts` },
        }],
        delayMs: 60,
      })
      return
    }
    if (marker === 'file-paths-tool') {
      const repoDir = state.repoDir || '.'
      await streamResponse(res, {
        blocks: [{
          type: 'tool_use',
          id: 'toolu_paths_live_read',
          name: 'Read',
          input: { file_path: `${repoDir}/src/active.ts` },
        }],
        delayMs: 60,
      })
      return
    }
    if (marker === 'subagent') {
      await streamResponse(res, {
        blocks: [{
          type: 'tool_use',
          id: 'toolu_subagent_step1',
          name: 'Agent',
          input: {
            description: 'Audit dock order',
            prompt: 'AUDIT_SUBAGENT: inspect the chat dock ordering and report back concisely.',
            subagent_type: 'general-purpose',
            run_in_background: false,
          },
        }],
      })
      return
    }
    if (marker === 'permission-once') {
      await streamResponse(res, {
        blocks: [{
          type: 'tool_use',
          id: 'toolu_permission_once',
          name: 'Bash',
          input: { command: 'touch once-marker.txt', description: 'Write an approval marker file' },
        }],
      })
      return
    }
    if (marker === 'permission-session') {
      await streamResponse(res, {
        blocks: [{
          type: 'tool_use',
          id: 'toolu_permission_session',
          name: 'Bash',
          input: { command: 'touch session-marker.txt', description: 'Write a session marker file' },
        }],
      })
      return
    }
    if (marker === 'permission-deny') {
      await streamResponse(res, {
        blocks: [{
          type: 'tool_use',
          id: 'toolu_permission_deny',
          name: 'Bash',
          input: { command: 'touch denied-marker.txt', description: 'Write a denied marker file' },
        }],
      })
      return
    }
    if (marker === 'background') {
      await streamResponse(res, {
        blocks: [{
          type: 'tool_use',
          id: 'toolu_background_step1',
          name: 'Bash',
          input: {
            command: 'sleep 120',
            description: 'Watch dev server',
            run_in_background: true,
          },
        }],
      })
      return
    }
    if (marker === 'stop-turn') {
      await streamResponse(res, {
        blocks: [{
          type: 'text',
          stream: ['This turn ', 'was stopped ', 'before it ', 'could finish.'],
        }],
        initialDelayMs: 12000,
        delayMs: 700,
      })
      return
    }
    if (marker === 'slow-turn') {
      await streamResponse(res, {
        blocks: [{
          type: 'text',
          stream: [
            'Working through ', 'the long task ', 'step by step. ',
            'Checking files ', 'and tests ', 'before answering. ',
            'Still running ', 'for the live ', 'status line. ',
            'Final checks ', 'in progress. ',
          ],
        }],
        delayMs: 600,
      })
      return
    }
    if (marker === 'slow-after-edit') {
      await streamResponse(res, {
        blocks: [{
          type: 'tool_use',
          id: 'toolu_active_edit',
          name: 'Edit',
          input: {
            file_path: 'src/active.ts',
            old_string: 'export const active = 1',
            new_string: 'export const active = 2',
          },
        }],
      })
      return
    }
    if (marker === 'bot-worker') {
      const repoRef = state.repoRef || 'host/repo'
      await streamResponse(res, {
        blocks: [{
          type: 'tool_use',
          id: 'toolu_bot_worker',
          name: 'Bash',
          input: {
            command: `$ICODE_CLI_COMMAND worker start --repo ${repoRef} --title "Fix login" --prompt "Fix the login redirect [[scenario:worker-slow]]"`,
            description: 'Dispatch a worker to fix login',
          },
        }],
      })
      return
    }
    if (marker === 'worker-slow') {
      const chunks = []
      for (let index = 0; index < 12; index += 1) {
        chunks.push('Inspecting ', 'the login ', 'redirect ', 'and tests. ')
      }
      await streamResponse(res, {
        blocks: [{ type: 'text', stream: chunks }],
        delayMs: 600,
      })
      return
    }
    if (marker === 'bot-home') {
      await streamResponse(res, {
        blocks: [{
          type: 'text',
          stream: ['Ready to ', 'coordinate ', 'work and ', 'dispatch ', 'repo workers.'],
        }],
        delayMs: 100,
      })
      return
    }
    if (marker === 'steer') {
      await streamResponse(res, {
        blocks: [{
          type: 'text',
          stream: ['Steered ', 'follow-up ', 'applied while ', 'the turn kept ', 'running.'],
        }],
        delayMs: 140,
      })
      return
    }
    if (marker === 'paused-send') {
      await streamResponse(res, {
        blocks: [{
          type: 'text',
          stream: ['Sent the ', 'queued message ', 'immediately.'],
        }],
        delayMs: 120,
      })
      return
    }
    if (marker === 'compact' || /\/compact/.test(lastText)) {
      await streamResponse(res, {
        blocks: [{ type: 'text', stream: ['Compacting ', 'the context.'] }],
        delayMs: 100,
      })
      return
    }
    await streamResponse(res, {
      blocks: [{ type: 'text', text: 'Scenario complete.' }],
    })
  }

  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    let body = {}
    try {
      body = raw ? JSON.parse(raw) : {}
    } catch {
      body = {}
    }
    state.requestCount += 1
    if (req.method === 'POST' && req.url.includes('count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ input_tokens: 120 }))
      return
    }
    if (req.method === 'POST' && req.url.includes('/messages')) {
      try {
        await handleMessages(body, res)
      } catch (error) {
        log('provider.error', String(error?.stack ?? error))
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: String(error) } }))
      }
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{}')
  })

  return {
    server,
    requests,
    state,
    async listen() {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      return server.address().port
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()))
    },
  }
}
