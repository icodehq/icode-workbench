import type { BotGroupPost, BotGroupReceipt } from '@shared/client/types/group'
import { structuralValuesEqual } from '@shared/group/structural-equal'

export const EMPTY_GROUP_RECEIPTS: readonly BotGroupReceipt[] = []

export interface GroupReceiptIndex {
  /** Receipts keyed by the id of the rendered member turn they resolved to. */
  byTurn: ReadonlyMap<string, readonly BotGroupReceipt[]>
  /** Receipts without a rendered turn, keyed by their fallback post block. */
  byPost: ReadonlyMap<string, readonly BotGroupReceipt[]>
}

/**
 * Places each processed receipt on its member turn. A receipt whose turn is not
 * part of the loaded transcript falls back to its post block by `postId` so it
 * is never dropped or pulled out of message order.
 */
export function indexGroupReceipts(posts: readonly BotGroupPost[]): GroupReceiptIndex {
  const turnIds = new Set<string>()
  const postIds = new Set<string>()
  for (const post of posts) {
    postIds.add(post.id)
    for (const turn of post.turns) turnIds.add(turn.id)
  }
  const byTurn = new Map<string, BotGroupReceipt[]>()
  const byPost = new Map<string, BotGroupReceipt[]>()
  const add = (map: Map<string, BotGroupReceipt[]>, key: string, receipt: BotGroupReceipt): void => {
    const existing = map.get(key)
    if (existing === undefined) map.set(key, [receipt])
    else existing.push(receipt)
  }
  for (const post of posts) {
    for (const receipt of post.receipts) {
      if (receipt.turnId !== '' && turnIds.has(receipt.turnId)) {
        add(byTurn, receipt.turnId, receipt)
        continue
      }
      const fallbackPostId = postIds.has(receipt.postId) ? receipt.postId : post.id
      add(byPost, fallbackPostId, receipt)
    }
  }
  return { byTurn, byPost }
}

export function groupReceiptsEqual(
  left: readonly BotGroupReceipt[],
  right: readonly BotGroupReceipt[],
): boolean {
  return left === right || structuralValuesEqual(left, right)
}

/** A denied approval is the only receipt tone that needs error styling. */
export function receiptIsDenied(receipt: BotGroupReceipt): boolean {
  if (receipt.kind === 'answer') return false
  const decision = receipt.decision.trim().toLowerCase()
  return decision === 'deny' || decision === 'denied' ||
    decision === 'reject' || decision === 'rejected'
}
