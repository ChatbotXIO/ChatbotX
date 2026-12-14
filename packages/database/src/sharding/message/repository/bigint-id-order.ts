/**
 * Orders bigint-as-string ids numerically (shorter first, then lexicographic),
 * without parsing: any two writers agree on the order, which is all the lock
 * order needs.
 */
export const compareBigintIds = (a: string, b: string): number => {
  if (a.length !== b.length) {
    return a.length - b.length
  }
  if (a === b) {
    return 0
  }
  return a < b ? -1 : 1
}

/** Descending numeric order of two bigint-as-string ids (a sort comparator). */
export const compareIdDesc = (a: string, b: string): number =>
  compareBigintIds(b, a)
