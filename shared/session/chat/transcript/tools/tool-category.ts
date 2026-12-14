import type { ChatToolRow } from '@shared/chat/projection'

export type ToolCategory = 'command' | 'read' | 'edit' | 'search' | 'web' | 'plan' | 'agent' | 'other'

export function toolCategory(name: string): ToolCategory {
  const value = name.toLowerCase()
  if (/(bash|shell|command|exec|terminal)/u.test(value)) return 'command'
  if (/(read|view|cat)/u.test(value)) return 'read'
  if (/(edit|write|patch|replace|create)/u.test(value)) return 'edit'
  if (/(grep|glob|search|find)/u.test(value)) return 'search'
  if (/(web|fetch|http|browser)/u.test(value)) return 'web'
  if (/(todo|plan)/u.test(value)) return 'plan'
  if (/(task|agent|subagent)/u.test(value)) return 'agent'
  return 'other'
}

export function toolVerb(category: ToolCategory, status: string): string {
  const running = status === 'running'
  const failed = status === 'failed'
  switch (category) {
    case 'command': return running ? 'Running' : failed ? 'Failed to run' : 'Ran'
    case 'read': return running ? 'Reading' : failed ? 'Failed to read' : 'Read'
    case 'edit': return running ? 'Editing' : failed ? 'Failed to edit' : 'Edited'
    case 'search': return running ? 'Searching' : failed ? 'Failed to search' : 'Searched'
    case 'web': return running ? 'Fetching' : failed ? 'Failed to fetch' : 'Fetched'
    case 'plan': return running ? 'Updating plan' : failed ? 'Failed to update plan' : 'Updated plan'
    case 'agent': return running ? 'Running agent' : failed ? 'Agent failed' : 'Ran agent'
    case 'other': return running ? 'Using' : failed ? 'Failed' : 'Used'
  }
}

export function toolSummaryPart(category: ToolCategory, count: number, running: boolean): string {
  const one = count === 1
  switch (category) {
    case 'command': return `${running ? 'Running' : 'Ran'} ${String(count)} ${one ? 'command' : 'commands'}`
    case 'read': return `${running ? 'Reading' : 'Read'} ${String(count)} ${one ? 'file' : 'files'}`
    case 'edit': return `${running ? 'Editing' : 'Edited'} ${String(count)} ${one ? 'file' : 'files'}`
    case 'search': return `${running ? 'Searching' : 'Searched'} ${String(count)} ${one ? 'time' : 'times'}`
    case 'web': return `${running ? 'Fetching' : 'Fetched'} ${String(count)} ${one ? 'page' : 'pages'}`
    case 'plan': return running ? 'Updating the plan' : 'Updated the plan'
    case 'agent': return `${running ? 'Running' : 'Ran'} ${String(count)} ${one ? 'agent' : 'agents'}`
    case 'other': return `${running ? 'Using' : 'Used'} ${String(count)} ${one ? 'tool' : 'tools'}`
  }
}

/** A run reads as a sentence ("Read 2 files · Ran 1 command"), the way Orca summarizes tools. */
export function toolRunSummary(items: ChatToolRow[], running: boolean): string {
  const counts = new Map<ToolCategory, number>()
  for (const item of items) {
    const category = toolCategory(item.name)
    counts.set(category, (counts.get(category) ?? 0) + 1)
  }
  const order: ToolCategory[] = ['command', 'read', 'edit', 'search', 'web', 'plan', 'agent', 'other']
  const parts = order.flatMap((category) => {
    const count = counts.get(category) ?? 0
    return count > 0 ? [toolSummaryPart(category, count, running)] : []
  })
  return parts.length > 0 ? parts.join(' · ') : (running ? 'Running tools' : 'Ran tools')
}
