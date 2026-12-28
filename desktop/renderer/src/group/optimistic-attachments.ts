export interface OptimisticGroupAttachment {
  id: string
  name: string
  mime: string
  previewUrl: string | null
}

const staged = new Map<string, OptimisticGroupAttachment>()

/** Remember the local preview for a just-sent attachment until the snapshot lands. */
export function stageOptimisticGroupAttachment(attachment: OptimisticGroupAttachment): void {
  staged.set(attachment.id, attachment)
}

/** Read and clear the optimistic previews for one submitted post. */
export function takeOptimisticGroupAttachments(ids: readonly string[]): OptimisticGroupAttachment[] {
  const out: OptimisticGroupAttachment[] = []
  for (const id of ids) {
    const entry = staged.get(id)
    if (entry === undefined) continue
    staged.delete(id)
    out.push(entry)
  }
  return out
}

export function forgetOptimisticGroupAttachment(id: string): void {
  staged.delete(id)
}
