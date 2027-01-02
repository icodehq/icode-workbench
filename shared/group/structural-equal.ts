/**
 * Structural equality for JSON-shaped values. Used by the group transcript
 * reducer so unchanged posts and turns keep their object identity and memoized
 * rows skip work on every snapshot refresh.
 */
export function structuralValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return false
  }
  const leftArray = Array.isArray(left)
  const rightArray = Array.isArray(right)
  if (leftArray !== rightArray) return false
  if (leftArray && rightArray) {
    if (left.length !== right.length) return false
    for (let index = 0; index < left.length; index += 1) {
      if (!structuralValuesEqual(left[index], right[index])) return false
    }
    return true
  }
  if (left instanceof Date || right instanceof Date) {
    return left instanceof Date && right instanceof Date && left.getTime() === right.getTime()
  }
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord).filter((key) => leftRecord[key] !== undefined)
  const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined)
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(rightRecord, key)) return false
    if (!structuralValuesEqual(leftRecord[key], rightRecord[key])) return false
  }
  return true
}
