import { createInterface } from 'node:readline'

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
const badState = process.argv.includes('bad-state')
const legacy = process.argv.includes('legacy')

function send(record) {
  process.stdout.write(`${JSON.stringify(record)}\n`)
}

function completeTurn() {
  send({ type: 'message_end', message: { role: 'assistant', content: 'OK' } })
  send({ type: 'agent_end', willRetry: false })
  if (!legacy) send({ type: 'agent_settled', aborted: false })
}

lines.on('line', (line) => {
  if (line.trim() === '') return
  const frame = JSON.parse(line)
  if (frame.type === 'get_state') {
    if (badState) {
      send({ type: 'response', command: 'get_state', success: false, error: 'fixture state failed' })
      return
    }
    send({
      type: 'response',
      command: 'get_state',
      success: true,
      data: { sessionFile: '/tmp/pi-fixture-session.jsonl', sessionId: 'pi-fixture' },
    })
    return
  }
  if (frame.type === 'prompt') {
    const promptText = String(frame.message).toLowerCase()
    send({
      type: 'response',
      command: 'prompt',
      success: true,
      data: { disposition: 'started' },
    })
    send({ type: 'message_start' })
    send({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'O', contentIndex: 0 },
    })
    if (promptText.includes('error')) {
      send({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [],
          stopReason: 'error',
          errorMessage: 'fixture provider error',
        },
      })
      send({ type: 'agent_end', willRetry: false })
      send({ type: 'agent_settled', aborted: false })
      return
    }
    if (promptText.includes('exit')) {
      setTimeout(() => process.exit(3), 10)
      return
    }
    if (promptText.includes('abort-wait')) return
    if (promptText.includes('tools')) {
      send({
        type: 'tool_execution_start',
        toolCallId: 'tool-1',
        toolName: 'bash',
        args: { command: 'ls' },
      })
      send({
        type: 'tool_execution_update',
        toolCallId: 'tool-1',
        partialResult: 'files',
      })
      send({
        type: 'tool_execution_end',
        toolCallId: 'tool-1',
        result: 'files',
        isError: false,
      })
    }
    if (promptText.includes('confirm-wait')) {
      send({
        type: 'confirm',
        id: 'confirm-1',
        title: 'Wait for cancellation?',
        message: 'The fixture keeps this dialog open.',
      })
      return
    }
    if (promptText.includes('permission')) {
      send({
        type: 'confirm',
        id: 'confirm-1',
        title: 'Allow the fixture action?',
        message: 'The fixture needs confirmation.',
      })
      return
    }
    if (promptText.includes('question')) {
      send({
        type: 'select',
        id: 'select-1',
        title: 'Pick a fixture option',
        options: ['A', 'B'],
        message: 'The fixture needs a choice.',
      })
      return
    }
    if (promptText.includes('think')) {
      send({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'pondering' },
            { type: 'text', text: 'OK' },
          ],
        },
      })
      send({ type: 'agent_end', willRetry: false })
      if (!legacy) send({ type: 'agent_settled', aborted: false })
      return
    }
    send({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'K', contentIndex: 0 },
    })
    completeTurn()
    return
  }
  if (frame.type === 'abort') {
    send({ type: 'response', command: 'abort', success: true })
    send({ type: 'turn_end' })
    return
  }
  if (frame.type === 'extension_ui_response') {
    if (frame.id === 'confirm-1' || frame.id === 'select-1') {
      send({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'K', contentIndex: 0 },
      })
      completeTurn()
    }
  }
})

process.on('SIGTERM', () => process.exit(0))
process.stdin.on('end', () => process.exit(0))
