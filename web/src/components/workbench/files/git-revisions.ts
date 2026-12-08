/** Git's canonical empty tree, used as the "from" side of a root commit. */
export const EMPTY_TREE_OID = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

export function shortRevision(value: string): string {
  return value.length > 8 ? value.slice(0, 8) : value
}

export function fileLabel(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path
}
