/** The two fields threading needs; any comment shape that has them works. */
export type CommentThreadItem = {
  id: string
  parentCommentId: string | null
}

/** One root comment with every reply under it, shown as a single indented level. */
export type CommentThread<T extends CommentThreadItem> = {
  comment: T
  replies: T[]
}

/**
 * The ids that sit on a parent cycle (self-parent, A and B parenting each other,
 * longer loops): no topmost ancestor exists for them, so each becomes a root.
 */
const findCycleMembers = <T extends CommentThreadItem>(
  byId: ReadonlyMap<string, T>,
): ReadonlySet<string> => {
  const done = new Set<string>()
  const members = new Set<string>()
  for (const start of byId.keys()) {
    const path: string[] = []
    const onPath = new Set<string>()
    let current: string | null = start
    while (current !== null && byId.has(current) && !done.has(current)) {
      if (onPath.has(current)) {
        for (const id of path.slice(path.indexOf(current))) {
          members.add(id)
        }
        break
      }
      onPath.add(current)
      path.push(current)
      current = byId.get(current)?.parentCommentId ?? null
    }
    for (const id of path) {
      done.add(id)
    }
  }
  return members
}

/**
 * Groups comments given in display order (oldest first) into root comments with
 * their replies, at most two levels. A reply goes under the topmost *loaded*
 * ancestor; a comment whose parent is not loaded (older page, filtered out,
 * deleted) is a root, and moves under its parent once that parent is loaded.
 * Both roots and replies keep the input order. A repeated id keeps its first
 * occurrence.
 */
export const buildCommentThreads = <T extends CommentThreadItem>(
  items: readonly T[],
): CommentThread<T>[] => {
  const byId = new Map<string, T>()
  for (const item of items) {
    if (!byId.has(item.id)) {
      byId.set(item.id, item)
    }
  }
  const cycleMembers = findCycleMembers(byId)

  const rootIdOf = (item: T): string => {
    let current = item
    while (!cycleMembers.has(current.id)) {
      const parent =
        current.parentCommentId === null
          ? undefined
          : byId.get(current.parentCommentId)
      if (!parent) {
        break
      }
      current = parent
    }
    return current.id
  }

  const threads = new Map<string, CommentThread<T>>()
  const replies: [string, T][] = []
  for (const item of byId.values()) {
    const rootId = rootIdOf(item)
    if (rootId === item.id) {
      threads.set(item.id, { comment: item, replies: [] })
    } else {
      replies.push([rootId, item])
    }
  }
  for (const [rootId, reply] of replies) {
    threads.get(rootId)?.replies.push(reply)
  }
  return [...threads.values()]
}
