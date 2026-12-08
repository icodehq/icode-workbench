import { apiPath } from './base'

export function repoOperationSocketPath(hostId: string, ticket: string): string {
  return apiPath(`/v1/hosts/${encodeURIComponent(hostId)}/repo-operations/ws?ticket=${encodeURIComponent(ticket)}`)
}

export function repoOperationSocketURL(origin: string, path: string): string {
  const url = new URL(path, origin)
  if (url.protocol === 'https:') url.protocol = 'wss:'
  else if (url.protocol === 'http:') url.protocol = 'ws:'
  return url.toString()
}
