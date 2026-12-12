const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Where one statement's age brackets end: <= 30 days, <= 120 days, <= 1 year,
 * <= 3 years, older. Five brackets at most, so a page costs at most five
 * statements per database.
 */
const AGE_EDGES_MS = [30, 120, 365, 3 * 365].map((days) => days * DAY_MS)

export interface AgeBucket<Item> {
  items: Item[]
  /** The oldest instant of the bucket: a constant no later than every item's. */
  lowerBound: Date
}

/**
 * Items grouped by how old their instant is, newest bucket first, empty
 * buckets left out. A statement that bounds a hypertable scan below by ONE
 * constant plans every chunk since that constant (planning cost grows with the
 * chunk count, measured at 250 ms for a 2021 bound on 700 weekly chunks), so
 * one stale item must never lower the bound of the recent ones: each bucket
 * is read by its own statement with its own bound.
 */
export const bucketByAge = <Item>(
  items: Item[],
  instantOf: (item: Item) => Date,
  now: Date = new Date(),
): AgeBucket<Item>[] => {
  const buckets = new Map<number, AgeBucket<Item>>()
  for (const item of items) {
    const instant = instantOf(item)
    const age = now.getTime() - instant.getTime()
    const index = AGE_EDGES_MS.filter((edge) => age > edge).length
    const bucket = buckets.get(index)
    if (bucket) {
      bucket.items.push(item)
      if (instant < bucket.lowerBound) {
        bucket.lowerBound = instant
      }
    } else {
      buckets.set(index, { items: [item], lowerBound: instant })
    }
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, bucket]) => bucket)
}
