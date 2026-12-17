/** Run async work over items with a bounded number of workers. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  const concurrency = Math.max(1, Math.min(Math.floor(limit), items.length))
  let next = 0
  const run = async (): Promise<void> => {
    while (true) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await worker(items[index] as T, index)
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => run()))
  return results
}
