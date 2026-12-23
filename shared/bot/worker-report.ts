/** Structured view of one worker report wake prompt written by icode-api. */
export interface ParsedWorkerReport {
  workerId: string
  title: string
  repo: string
  branch: string
  status: string
  waitReason?: string
  error?: string
  report: string
}

/**
 * Parses the wake prompt the API sends to Bot chats into the data the
 * transcript needs. Keeping the report in the turn itself means earlier
 * worker cards stay accurate after the worker is continued.
 */
export function parseWorkerReportPrompt(prompt: string): ParsedWorkerReport {
  const result: ParsedWorkerReport = {
    workerId: '',
    title: 'Worker report',
    repo: '',
    branch: '',
    status: 'completed',
    report: '',
  }
  const lines = prompt.split(/\r?\n/)
  const body: string[] = []
  let inBody = false
  for (const raw of lines) {
    const line = raw.trimEnd()
    if (!inBody) {
      if (line.startsWith('Use `$ICODE_CLI_COMMAND ') || line.startsWith('Use `icodectl ')) break
      if (line.startsWith('Worker: ')) {
        const content = line.slice('Worker: '.length).trim()
        const [id, ...rest] = content.split(' — ')
        result.workerId = (id ?? '').trim()
        if (rest.length > 0 && rest.join(' — ').trim() !== '') {
          result.title = rest.join(' — ').trim()
        }
        continue
      }
      if (line.startsWith('Repo: ')) {
        const content = line.slice('Repo: '.length).trim()
        const [repoPart, branchPart] = content.split(' · branch ')
        result.repo = (repoPart ?? '').trim()
        result.branch = branchPart === undefined || branchPart.trim() === '?' ? '' : branchPart.trim()
        continue
      }
      if (line.startsWith('Worktree: ')) continue
      if (line.startsWith('Status: ')) {
        const content = line.slice('Status: '.length).trim()
        const match = /^([a-z-]+)(?:\s+\(([^)]+)\))?/u.exec(content)
        if (match !== null) {
          result.status = match[1] ?? 'completed'
          if (match[2] !== undefined && match[2] !== '') result.waitReason = match[2]
        }
        continue
      }
      if (line.startsWith('Error: ')) {
        result.error = line.slice('Error: '.length).trim()
        continue
      }
      if (line.trim() === '') {
        inBody = true
      }
      continue
    }
    if (line.startsWith('Use `$ICODE_CLI_COMMAND ') || line.startsWith('Use `icodectl ')) break
    body.push(line)
  }
  result.report = body.join('\n').trim()
  return result
}
