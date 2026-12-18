import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"

/** A snapshot is served as fresh for this long (Meta refreshes insights every 15 minutes). */
const SNAPSHOT_FRESH_MS = 15 * 60 * 1000
/** A snapshot built for a slower-moving source (Google Ads campaign totals) is fresh this long. */
export const SLOW_SOURCE_SNAPSHOT_FRESH_MS = 60 * 60 * 1000
/** A snapshot stays readable this long past creation (twice its fresh window), only so a blocked or failed rebuild can serve it as stale. */
const retentionSecondsOf = (freshForMs: number = SNAPSHOT_FRESH_MS): number =>
  (2 * freshForMs) / 1000
/** The workspace index outlives its longest-lived snapshot; each body and pointer expires on its own TTL. */
const INDEX_RETENTION_SECONDS = retentionSecondsOf(
  SLOW_SOURCE_SNAPSHOT_FRESH_MS,
)
/** Ad reports and charts share the workspace's index: room for both. */
export const MAX_SNAPSHOTS_PER_WORKSPACE = 40
const MAX_SNAPSHOT_BYTES_PER_WORKSPACE = 32 * 1024 * 1024
const MAX_SCORE = Number.MAX_SAFE_INTEGER

const LOCK_TTL_SECONDS = 30
const LOCK_RENEW_MS = 10_000
const WAIT_DEADLINE_MS = 60_000
const WAIT_POLL_MS = 500
// A failed build's answer is kept just long enough for the requests waiting on it.
const OUTCOME_TTL_SECONDS = 10

/** What the store needs of a snapshot: its server-generated id, when it was built (epoch ms) and its approximate serialized size. */
export type SnapshotMeta = {
  id: string
  builtAt: number
  bytes: number
  /** Fresh for this long instead of `SNAPSHOT_FRESH_MS` (a partial aggregate is retried sooner). */
  freshForMs?: number
}

type Envelope<S extends SnapshotMeta> = { snapshot: S; keyHash: string }

/** The key's current snapshot, small enough to read on every waiter poll without fetching the body. */
type Pointer = { id: string; builtAt: number; freshForMs?: number }

const bodyKey = (workspaceId: string, id: string): string =>
  `ads:report:snap:${workspaceId}:${id}`
const pointerKey = (keyHash: string): string => `ads:report:ptr:${keyHash}`
const indexKey = (workspaceId: string): string =>
  `ads:report:index:${workspaceId}`
const lockKey = (keyHash: string): string => `ads:report:lock:${keyHash}`
const outcomeKey = (keyHash: string): string => `ads:report:outcome:${keyHash}`

export const isFresh = (
  builtAt: number,
  freshForMs: number = SNAPSHOT_FRESH_MS,
): boolean => Date.now() - builtAt < freshForMs

/** A Redis failure on an optional step is logged, never thrown: the cache is an accelerator, not a dependency. */
async function bestEffort<T>(
  what: string,
  operation: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await operation()
  } catch (err) {
    logger.warn({ err }, `Ad performance report: ${what} failed`)
    return
  }
}

async function readBody<S extends SnapshotMeta>(
  workspaceId: string,
  keyHash: string,
  id: string,
): Promise<S | null> {
  const envelope = await distributedStore.get<Envelope<S>>(
    bodyKey(workspaceId, id),
  )
  return envelope?.keyHash === keyHash ? envelope.snapshot : null
}

/**
 * The snapshot for this exact key: the requested id only when it was stored
 * under the same key hash (the hash covers the workspace), else the key's
 * current one. Fresh or stale; never one built for another key. A Redis failure
 * is a miss.
 */
export async function findSnapshot<S extends SnapshotMeta>(input: {
  workspaceId: string
  keyHash: string
  snapshotId?: string
}): Promise<S | null> {
  const { workspaceId, keyHash, snapshotId } = input
  const found = await bestEffort("snapshot read", async () => {
    const byId = snapshotId
      ? await readBody<S>(workspaceId, keyHash, snapshotId)
      : null
    if (byId) {
      return byId
    }
    const pointer = await distributedStore.get<Pointer>(pointerKey(keyHash))
    return pointer ? await readBody<S>(workspaceId, keyHash, pointer.id) : null
  })
  return found ?? null
}

/** The key's current snapshot only while it is fresh; a stale one is rejected from the pointer alone, without fetching its body. */
export async function findFreshSnapshot<S extends SnapshotMeta>(input: {
  workspaceId: string
  keyHash: string
}): Promise<S | null> {
  const { workspaceId, keyHash } = input
  const found = await bestEffort("snapshot read", async () => {
    const pointer = await distributedStore.get<Pointer>(pointerKey(keyHash))
    return pointer && isFresh(pointer.builtAt, pointer.freshForMs)
      ? await readBody<S>(workspaceId, keyHash, pointer.id)
      : null
  })
  return found ?? null
}

/**
 * Stores the snapshot, then trims the workspace to its newest
 * `MAX_SNAPSHOTS_PER_WORKSPACE` and `MAX_SNAPSHOT_BYTES_PER_WORKSPACE`. The
 * index is a sorted set whose members carry each snapshot's size
 * (`<id>:<bytes>`), so the totals need no scan. Every key has a TTL.
 */
export async function saveSnapshot<S extends SnapshotMeta>(input: {
  workspaceId: string
  keyHash: string
  snapshot: S
}): Promise<void> {
  const { workspaceId, keyHash, snapshot } = input
  const envelope: Envelope<S> = { snapshot, keyHash }
  const retentionSeconds = retentionSecondsOf(snapshot.freshForMs)
  const pointer: Pointer = {
    id: snapshot.id,
    builtAt: snapshot.builtAt,
    ...(snapshot.freshForMs === undefined
      ? {}
      : { freshForMs: snapshot.freshForMs }),
  }
  await bestEffort("snapshot write", async () => {
    await distributedStore.put(
      bodyKey(workspaceId, snapshot.id),
      envelope,
      retentionSeconds,
    )
    await distributedStore.put(pointerKey(keyHash), pointer, retentionSeconds)
    await distributedStore.zadd(
      indexKey(workspaceId),
      // Scored by the moment the entry may leave: each snapshot's own retention.
      snapshot.builtAt + retentionSeconds * 1000,
      `${snapshot.id}:${snapshot.bytes}`,
    )
    await distributedStore.expire(
      indexKey(workspaceId),
      INDEX_RETENTION_SECONDS,
    )
    await trimIndex(workspaceId, Date.now(), `${snapshot.id}:${snapshot.bytes}`)
  })
}

type IndexEntry = { member: string; id: string; bytes: number }

const parseMember = (member: string): IndexEntry => {
  const [id = "", bytes = "0"] = member.split(":")
  return { member, id, bytes: Number(bytes) }
}

async function trimIndex(
  workspaceId: string,
  now: number,
  saved: string,
): Promise<void> {
  const index = indexKey(workspaceId)
  const expired = (await distributedStore.zrangebyscore(index, 0, now)).map(
    parseMember,
  )
  const expiredMembers = new Set(expired.map((entry) => entry.member))
  const live = (await distributedStore.zrangebyscore(index, 0, MAX_SCORE))
    .filter((member) => !expiredMembers.has(member))
    .map(parseMember)

  // Soonest to leave first. The snapshot just saved always stays: it is the
  // caller's answer, whatever its score against longer-lived neighbours.
  const evicted = expired.filter((entry) => entry.member !== saved)
  const candidates = live.filter((entry) => entry.member !== saved)
  let bytes = live.reduce((sum, entry) => sum + entry.bytes, 0)
  let kept = live.length
  for (const oldest of candidates) {
    if (
      kept <= MAX_SNAPSHOTS_PER_WORKSPACE &&
      bytes <= MAX_SNAPSHOT_BYTES_PER_WORKSPACE
    ) {
      break
    }
    evicted.push(oldest)
    bytes -= oldest.bytes
    kept -= 1
  }
  for (const entry of evicted) {
    await distributedStore.zrem(index, entry.member)
  }
  await distributedStore.delete(
    evicted.map((entry) => bodyKey(workspaceId, entry.id)),
  )
}

export type BuildOutcome<S, F> =
  | { kind: "snapshot"; snapshot: S }
  | { kind: "failure"; failure: F }

export const failed = <F>(failure: F): BuildOutcome<never, F> => ({
  kind: "failure",
  failure,
})

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

/**
 * One build per key at a time. The winner holds a lock it renews while it
 * builds (a build outlives the lock's TTL); the others wait for the winner's
 * result for up to 60 s overall. The repo has no pub/sub or blocking primitive
 * for this, so the waiters use the same bounded check loop as the 20 s
 * `getOrRevalidate` waiter, here on the stored result. When Redis cannot take
 * the lock the build simply runs without coalescing.
 */
export async function runCoalesced<S extends SnapshotMeta, F>(input: {
  keyHash: string
  readFresh: () => Promise<S | null>
  build: () => Promise<BuildOutcome<S, F>>
  onTimeout: F
}): Promise<BuildOutcome<S, F>> {
  const { keyHash, readFresh, build, onTimeout } = input
  const lock = lockKey(keyHash)
  const owner = crypto.randomUUID()
  const deadline = Date.now() + WAIT_DEADLINE_MS
  let waited = false

  while (true) {
    if (waited) {
      const fresh = await readFresh()
      if (fresh) {
        return { kind: "snapshot", snapshot: fresh }
      }
      const failure = await bestEffort("outcome read", () =>
        distributedStore.get<F>(outcomeKey(keyHash)),
      )
      if (failure) {
        return { kind: "failure", failure }
      }
    }
    let claimed = false
    try {
      claimed = await distributedStore.claimKey(lock, owner, LOCK_TTL_SECONDS)
    } catch (err) {
      logger.warn({ err }, "Ad report lock unavailable; building uncoalesced")
      return await build()
    }
    if (claimed) {
      return await buildAsWinner({ keyHash, lock, owner, readFresh, build })
    }
    if (Date.now() >= deadline) {
      return { kind: "failure", failure: onTimeout }
    }
    waited = true
    await sleep(WAIT_POLL_MS)
  }
}

async function buildAsWinner<S extends SnapshotMeta, F>(input: {
  keyHash: string
  lock: string
  owner: string
  readFresh: () => Promise<S | null>
  build: () => Promise<BuildOutcome<S, F>>
}): Promise<BuildOutcome<S, F>> {
  const { keyHash, lock, owner, readFresh, build } = input
  const renewal = setInterval(() => {
    distributedStore
      .renewKeyIfOwner(lock, owner, LOCK_TTL_SECONDS)
      .then((renewed) => {
        if (!renewed) {
          logger.warn({ keyHash }, "Ad report build lost its lock")
        }
      })
      .catch((err) => logger.warn({ err }, "Ad report lock renewal failed"))
  }, LOCK_RENEW_MS)
  try {
    // A previous winner may have finished between our read and our claim.
    const fresh = await readFresh()
    if (fresh) {
      return { kind: "snapshot", snapshot: fresh }
    }
    await bestEffort("outcome clear", () =>
      distributedStore.delete(outcomeKey(keyHash)),
    )
    const outcome = await build()
    if (outcome.kind === "failure") {
      await bestEffort("outcome write", () =>
        distributedStore.put(
          outcomeKey(keyHash),
          outcome.failure,
          OUTCOME_TTL_SECONDS,
        ),
      )
    }
    return outcome
  } finally {
    clearInterval(renewal)
    await bestEffort("lock release", () =>
      distributedStore.releaseKeyIfOwner(lock, owner),
    )
  }
}
