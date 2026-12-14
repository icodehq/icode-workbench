import type { ChatRequest } from '@shared/client/types/chat'

export function requestPayload(request: ChatRequest): Record<string, any> {
  const value = request.payload
  return value !== null && typeof value === 'object' ? value as Record<string, any> : {}
}

export function requestOptions(payload: Record<string, any>): Array<{ label: string; description?: string }> {
  if (!Array.isArray(payload.options)) return []
  return payload.options.map((option: any) => typeof option === 'string'
    ? { label: option }
    : { label: String(option.label ?? ''), description: option.description })
    .filter((option) => option.label !== '')
}
