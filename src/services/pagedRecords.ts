/** Collect bounded API pages without silently truncating a clinic sync or crossing a session change. */
export async function collectPages<T>(
  fetchPage: (page: number) => Promise<{ items: T[]; totalPages: number }>,
  isCurrent: () => boolean,
): Promise<T[]> {
  const result: T[] = [];
  for (let page = 1; page <= 1000; page++) {
    if (!isCurrent()) throw new Error('Session changed during synchronization.');
    const response = await fetchPage(page);
    if (!isCurrent()) throw new Error('Session changed during synchronization.');
    if (!Array.isArray(response.items) || !Number.isSafeInteger(response.totalPages) || response.totalPages < 0) {
      throw new Error('Invalid paginated response.');
    }
    result.push(...response.items);
    if (page >= response.totalPages) return result;
  }
  throw new Error('Synchronization requires more pages than supported. Narrow the query and retry.');
}
