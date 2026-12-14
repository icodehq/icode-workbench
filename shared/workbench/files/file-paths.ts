/** Worktree-relative paths use forward slashes; the root is the empty string. */

export function parentPathOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index === -1 ? '' : path.slice(0, index)
}

export function basenameOf(path: string): string {
  const index = path.lastIndexOf('/')
  return index === -1 ? path : path.slice(index + 1)
}

export function isUnder(path: string, parent: string): boolean {
  return parent === '' || path === parent || path.startsWith(`${parent}/`)
}

export function ancestorsOf(path: string): string[] {
  const segments = path.split('/')
  const result: string[] = []
  let prefix = ''
  for (let index = 0; index < segments.length - 1; index += 1) {
    prefix = prefix === '' ? (segments[index] ?? '') : `${prefix}/${segments[index] ?? ''}`
    result.push(prefix)
  }
  return result
}
