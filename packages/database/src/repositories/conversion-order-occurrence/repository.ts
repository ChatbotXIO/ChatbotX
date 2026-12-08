import { metaCapiActionSourcePolicy } from "@chatbotx.io/utils/meta-capi"
import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  gte,
  inArray,
  lte,
  notInArray,
  or,
  type StatementTimeout,
  withLocalStatementTimeout,
} from "../../client"
import {
  type ConversionOriginStore,
  META_CAPI_OUTCOME_UNKNOWN_ERROR,
  originOccurredWindow,
  rawHistoryStart,
} from "../../partials/conversion-event"
import {
  adsConversionEventModel,
  conversionEventModel,
  conversionOrderOccurrenceModel,
  metaCapiEventModel,
} from "../../schema"

type Row = typeof conversionOrderOccurrenceModel.$inferInsert
type LedgerRow = typeof conversionOrderOccurrenceModel.$inferSelect

/** The destination, order and event an occurrence is allowed to produce one event for. */
export type OrderOccurrenceKey = Pick<
  Row,
  "workspaceId" | "channel" | "metaResourceId" | "orderId" | "eventType"
>

/** What is recorded about the working row that holds a key. */
export type OrderOccurrenceHolder = Pick<
  Row,
  "source" | "originStore" | "originId"
>

export type OrderOccurrenceClaim = OrderOccurrenceKey & OrderOccurrenceHolder

/** One string per key within a workspace; the order of its parts is the sort order of the claims. */
export const orderOccurrenceKeyOf = (
  key: Omit<OrderOccurrenceKey, "workspaceId">,
): string =>
  `${key.channel}:${key.metaResourceId}:${key.orderId}:${key.eventType}`

const byKey = (a: OrderOccurrenceClaim, b: OrderOccurrenceClaim): number => {
  const [left, right] = [orderOccurrenceKeyOf(a), orderOccurrenceKeyOf(b)]
  return Number(left > right) - Number(left < right)
}

const holderOf = (row: OrderOccurrenceHolder): OrderOccurrenceHolder => ({
  source: row.source,
  originStore: row.originStore,
  originId: row.originId,
})

/** What the two stores say about the event that holds a key. */
type HolderState = {
  /** The working row's status and `capiError`; null once it was pruned or deleted. */
  working: { status: string; error: string | null } | null
  /** The history row of the event (written in the transaction that ended it). */
  history: { status: string; errorCode: string | null; isTest: boolean } | null
}

const MS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * How far before its key an event may be backdated (the longest `maxEventAgeDays` of any
 * action source) plus a day: history is dropped by the event's `occurredAt`, so a
 * backdated event loses its history that much earlier than its key looks old.
 */
export const MAX_EVENT_BACKDATE_MS =
  (Math.max(
    ...Object.values(metaCapiActionSourcePolicy).map(
      (policy) => policy.maxEventAgeDays,
    ),
  ) +
    1) *
  MS_PER_DAY

const IN_FLIGHT_STATUSES: ReadonlySet<string> = new Set(["pending", "sending"])

/**
 * Whether the event that holds a key is provably NOT in Meta's live data, so a new
 * event may take the key over:
 * - failed with an answer or before a request was sent, any `skipped_*`, or expired:
 *   it never reached Meta;
 * - sent with a test event code (history `isTest`): excluded from ChatbotX
 *   statistics; Meta may still use it for ad measurement;
 * - the event is gone from both stores while history would still have it: nothing live.
 * Never: in flight (`pending`/`sending`), sent live, or failed `outcomeUnknown` (the
 * request may have been accepted; only an explicit resend may risk a duplicate), nor an
 * event gone from both stores whose key is older than the raw history (it may have been
 * sent live and pruned with its history).
 */
const holderIsReplaceable = (
  ledger: LedgerRow,
  state: HolderState,
): boolean => {
  const { working, history } = state
  if (working) {
    if (IN_FLIGHT_STATUSES.has(working.status)) {
      return false
    }
    if (working.status === "sent") {
      return history?.isTest === true
    }
    return working.error !== META_CAPI_OUTCOME_UNKNOWN_ERROR
  }
  if (!history) {
    return (
      ledger.createdAt.getTime() - MAX_EVENT_BACKDATE_MS >
      rawHistoryStart().getTime()
    )
  }
  if (history.status === "sent") {
    return history.isTest
  }
  if (history.status === "skipped") {
    return true
  }
  return (
    history.status === "failed" &&
    history.errorCode !== META_CAPI_OUTCOME_UNKNOWN_ERROR
  )
}

const keyFilter = (
  table: typeof conversionOrderOccurrenceModel,
  keys: Omit<OrderOccurrenceKey, "workspaceId">[],
) =>
  or(
    ...keys.map((key) =>
      and(
        eq(table.channel, key.channel),
        eq(table.metaResourceId, key.metaResourceId),
        eq(table.orderId, key.orderId),
        eq(table.eventType, key.eventType),
      ),
    ),
  )

const idsOf = (rows: LedgerRow[], store: LedgerRow["originStore"]): string[] =>
  rows.filter((row) => row.originStore === store).map((row) => row.originId)

const stateKeyOf = (row: LedgerRow): string =>
  `${row.originStore}:${row.originId}`

/**
 * Whether the working row alone leaves `holderIsReplaceable` undecided: only a holder
 * with no working row, or one that was sent (a test send is told by history), needs it.
 */
const needsHistory = (working: HolderState["working"] | undefined): boolean =>
  !working || working.status === "sent"

/** The history read of a takeover holds locks, so it may not run long. */
const HISTORY_READ_TIMEOUT: StatementTimeout = "5s"

type HistoryRow = NonNullable<HolderState["history"]> & {
  originStore: ConversionOriginStore
  originId: string
}

/** The history rows of these working rows of one store, bounded by `originStore` and an `occurredAt` window. */
export const holderHistoryQuery = (
  tx: DatabaseClient,
  input: { workspaceId: string; store: ConversionOriginStore; ids: string[] },
) => {
  const window = originOccurredWindow(input.ids)
  return tx
    .select({
      originStore: conversionEventModel.originStore,
      originId: conversionEventModel.originId,
      status: conversionEventModel.status,
      errorCode: conversionEventModel.errorCode,
      isTest: conversionEventModel.isTest,
    })
    .from(conversionEventModel)
    .where(
      and(
        eq(conversionEventModel.workspaceId, input.workspaceId),
        eq(conversionEventModel.originStore, input.store),
        inArray(conversionEventModel.originId, input.ids),
        window ? gte(conversionEventModel.occurredAt, window.from) : undefined,
        window ? lte(conversionEventModel.occurredAt, window.to) : undefined,
      ),
    )
}

/**
 * The history rows of the holders `needsHistory`, one query per origin store: bounded by
 * the store and by an `occurredAt` range derived from the holders' snowflake ids (as
 * `findByOrigin` does), so chunk exclusion applies and no unrelated compressed chunk is
 * opened. Under a lock (inside the takeover transaction) the read also runs under a
 * statement timeout, restored afterwards, so a slow read cannot hold the locks long.
 */
async function loadHistory(
  workspaceId: string,
  holders: LedgerRow[],
  tx: DatabaseClient,
  lock: boolean,
): Promise<HistoryRow[]> {
  const stores = [...new Set(holders.map((row) => row.originStore))]
  if (stores.length === 0) {
    return []
  }
  const readAll = async (): Promise<HistoryRow[]> => {
    const found: HistoryRow[] = []
    for (const store of stores) {
      found.push(
        ...(await holderHistoryQuery(tx, {
          workspaceId,
          store,
          ids: idsOf(holders, store),
        })),
      )
    }
    return found
  }
  return lock
    ? await tx.transaction((inner) =>
        withLocalStatementTimeout(inner, HISTORY_READ_TIMEOUT, readAll),
      )
    : await readAll()
}

/**
 * The state of each holder (by `holder.originStore:originId`). With `lock`, the working
 * rows are read `FOR UPDATE` in id order: a send's terminal write or a retry has to wait
 * for the transaction, and this reads the row after that write committed.
 */
async function loadHolderStates(
  workspaceId: string,
  rows: LedgerRow[],
  tx: DatabaseClient,
  lock: boolean,
): Promise<Map<string, HolderState>> {
  if (rows.length === 0) {
    return new Map()
  }
  const metaIds = idsOf(rows, "metaCapi")
  const adsIds = idsOf(rows, "adsConversion")
  const readWorking = async (
    table: typeof metaCapiEventModel | typeof adsConversionEventModel,
    ids: string[],
  ) => {
    if (ids.length === 0) {
      return []
    }
    const query = tx
      .select({
        id: table.id,
        status: table.capiStatus,
        error: table.capiError,
      })
      .from(table)
      .where(and(eq(table.workspaceId, workspaceId), inArray(table.id, ids)))
      .orderBy(asc(table.id))
    return await (lock ? query.for("update") : query)
  }
  const [metaRows, adsRows] = [
    await readWorking(metaCapiEventModel, metaIds),
    await readWorking(adsConversionEventModel, adsIds),
  ]
  const working = new Map<string, { status: string; error: string | null }>([
    ...metaRows.map((row) => [`metaCapi:${row.id}`, row] as const),
    ...adsRows.map((row) => [`adsConversion:${row.id}`, row] as const),
  ])
  const history = await loadHistory(
    workspaceId,
    rows.filter((row) => needsHistory(working.get(stateKeyOf(row)))),
    tx,
    lock,
  )
  const historyByHolder = new Map(
    history.map((row) => [`${row.originStore}:${row.originId}`, row]),
  )

  return new Map(
    rows.map((row) => {
      const holder = `${row.originStore}:${row.originId}`
      const live = working.get(holder)
      return [
        holder,
        {
          working: live ? { status: live.status, error: live.error } : null,
          history: historyByHolder.get(holder) ?? null,
        },
      ]
    }),
  )
}

/**
 * Moves a key from the event that holds it to an explicit extra attempt of the same
 * event (a resend copy) only when the holder is provably not in Meta's live data
 * (`holderIsReplaceable`: failed, skipped, a test send). A holder that reached Meta or
 * may have (sent, `outcomeUnknown`, in flight) keeps the key, so a failed copy never
 * lowers the protection the original gave the order. Does nothing unless `from` is the
 * current holder: a resend of an event that was already replaced must not steal the key
 * from the event that replaced it. Lock order as in `admit`: the ledger row first.
 */
async function moveKeyIfReplaceable(
  input: {
    key: OrderOccurrenceKey
    from: Pick<OrderOccurrenceHolder, "originStore" | "originId">
    to: Pick<OrderOccurrenceHolder, "originStore" | "originId">
  },
  tx: DatabaseClient,
): Promise<void> {
  const table = conversionOrderOccurrenceModel
  const where = and(
    eq(table.workspaceId, input.key.workspaceId),
    keyFilter(table, [input.key]),
  )
  const [row] = await tx.select().from(table).where(where).for("update")
  if (
    row?.originStore !== input.from.originStore ||
    row.originId !== input.from.originId
  ) {
    return
  }
  const state = (
    await loadHolderStates(input.key.workspaceId, [row], tx, true)
  ).get(stateKeyOf(row))
  if (!(state && holderIsReplaceable(row, state))) {
    return
  }
  await tx
    .update(table)
    .set({ ...input.to, createdAt: new Date() })
    .where(where)
}

/** What `lockForReissue` found about an event that is about to be retried or resent. */
export type ReissueState =
  | { state: "none" }
  | { state: "owned" }
  | { state: "gone" }
  | { state: "replaced"; holder: OrderOccurrenceHolder }

/**
 * The first step of a retry or resend of a Meta event that may hold an order key:
 * locks the key's ledger row, then the event's working row, in the lock order `admit`
 * uses (ledger, then working row), so a retry or resend cannot deadlock with a takeover
 * of the same event. Reports whether the event still owns the key (`owned`), nobody
 * holds it (`none`), another event replaced it (`replaced`), or the working row is gone.
 */
async function lockForReissue(
  input: { key: OrderOccurrenceKey; originId: string },
  tx: DatabaseClient,
): Promise<ReissueState> {
  const table = conversionOrderOccurrenceModel
  const [row] = await tx
    .select()
    .from(table)
    .where(
      and(
        eq(table.workspaceId, input.key.workspaceId),
        keyFilter(table, [input.key]),
      ),
    )
    .for("update")
  const [working] = await tx
    .select({ id: metaCapiEventModel.id })
    .from(metaCapiEventModel)
    .where(
      and(
        eq(metaCapiEventModel.workspaceId, input.key.workspaceId),
        eq(metaCapiEventModel.id, input.originId),
      ),
    )
    .for("update")
  const owned =
    row?.originStore === "metaCapi" && row.originId === input.originId
  if (row && !owned) {
    return { state: "replaced", holder: holderOf(row) }
  }
  if (!working) {
    return { state: "gone" }
  }
  return { state: owned ? "owned" : "none" }
}

/** A held key that a new event could take over, and the working rows to remove with it. */
type TakeoverPlan = {
  taken: LedgerRow[]
  blocked: Map<string, OrderOccurrenceHolder>
}

/**
 * Locks the contested keys, then decides each holder. Lock order (every writer of the
 * ledger follows it, so no cycle): ledger rows in key order, then the holder working
 * rows in id order. A send's terminal write, a retry and the prune take only the working
 * row (never the ledger), so they wait for or are waited on by exactly one side.
 */
async function planTakeover(
  contested: OrderOccurrenceClaim[],
  tx: DatabaseClient,
): Promise<{ plan: TakeoverPlan; vanished: OrderOccurrenceClaim[] }> {
  const table = conversionOrderOccurrenceModel
  const locked = await tx
    .select()
    .from(table)
    .where(
      and(
        eq(table.workspaceId, contested[0].workspaceId),
        keyFilter(table, contested),
      ),
    )
    .orderBy(
      asc(table.channel),
      asc(table.metaResourceId),
      asc(table.orderId),
      asc(table.eventType),
    )
    .for("update")
  const found = new Set(locked.map(orderOccurrenceKeyOf))
  const vanished = contested.filter(
    (claim) => !found.has(orderOccurrenceKeyOf(claim)),
  )
  const states = await loadHolderStates(
    contested[0].workspaceId,
    locked,
    tx,
    true,
  )
  const plan: TakeoverPlan = { taken: [], blocked: new Map() }
  for (const row of locked) {
    const state = states.get(stateKeyOf(row))
    if (state && holderIsReplaceable(row, state)) {
      plan.taken.push(row)
    } else {
      plan.blocked.set(orderOccurrenceKeyOf(row), holderOf(row))
    }
  }
  return { plan, vanished }
}

/** The ledger row is rewritten to the new event; a failed or skipped Meta event that a retry could revive is removed. */
async function applyTakeover(
  plan: TakeoverPlan,
  claimsByKey: Map<string, OrderOccurrenceClaim>,
  tx: DatabaseClient,
): Promise<void> {
  const table = conversionOrderOccurrenceModel
  for (const row of plan.taken) {
    const claim = claimsByKey.get(orderOccurrenceKeyOf(row))
    if (!claim) {
      continue
    }
    await tx
      .update(table)
      .set({
        source: claim.source,
        originStore: claim.originStore,
        originId: claim.originId,
        createdAt: new Date(),
      })
      .where(
        and(
          eq(table.workspaceId, row.workspaceId),
          eq(table.channel, row.channel),
          eq(table.metaResourceId, row.metaResourceId),
          eq(table.orderId, row.orderId),
          eq(table.eventType, row.eventType),
        ),
      )
  }
  // A failed Meta event can be moved back to `pending` by a retry: with the key now
  // held by a newer event, that would send the order twice. The history row keeps it.
  const revivable = idsOf(plan.taken, "metaCapi")
  if (revivable.length > 0) {
    await tx
      .delete(metaCapiEventModel)
      .where(
        and(
          eq(metaCapiEventModel.workspaceId, plan.taken[0].workspaceId),
          inArray(metaCapiEventModel.id, revivable),
          notInArray(metaCapiEventModel.capiStatus, [
            "pending",
            "sending",
            "sent",
          ]),
        ),
      )
  }
}

const MAX_ADMIT_ROUNDS = 3

/**
 * Reserves the keys; a key that is already held is left alone. Returns the keys
 * (`orderOccurrenceKeyOf`) this call reserved. Claims go in key order, so two
 * concurrent transactions sharing keys take the primary-key locks in the same
 * order and cannot deadlock; the one that loses waits for the winner's commit.
 */
const reserveKeys = async (
  claims: OrderOccurrenceClaim[],
  tx: DatabaseClient = db,
): Promise<Set<string>> => {
  if (claims.length === 0) {
    return new Set()
  }
  const reserved = await tx
    .insert(conversionOrderOccurrenceModel)
    .values(claims.toSorted(byKey))
    .onConflictDoNothing()
    .returning({
      channel: conversionOrderOccurrenceModel.channel,
      metaResourceId: conversionOrderOccurrenceModel.metaResourceId,
      orderId: conversionOrderOccurrenceModel.orderId,
      eventType: conversionOrderOccurrenceModel.eventType,
    })

  return new Set(reserved.map(orderOccurrenceKeyOf))
}

/**
 * The `oncePerOrder` ledger (see `conversionOrderOccurrenceModel`): written in the
 * transaction of the event each row admits, read when a later attempt for the same
 * destination, order and event loses the key.
 */
export const conversionOrderOccurrenceRepository = {
  reserve: reserveKeys,

  /**
   * Takes the keys for the claimed events, inside the transaction that inserted them.
   * A key nobody holds is reserved; a key held by an event that is provably not in
   * Meta's live data (`holderIsReplaceable`) is taken over; every other claim is
   * returned as refused with the holder that blocks it. Of several claims naming one key
   * only the first competes, the rest are refused with it as the holder.
   * Two transactions competing for one takeable key serialize on the ledger row's lock:
   * the second reads the first's new holder, which is in flight, and is refused.
   */
  async admit(
    claims: OrderOccurrenceClaim[],
    tx: DatabaseClient,
  ): Promise<Map<OrderOccurrenceClaim, OrderOccurrenceHolder>> {
    const leaders = new Map<string, OrderOccurrenceClaim>()
    const followers: OrderOccurrenceClaim[] = []
    for (const claim of claims) {
      const key = orderOccurrenceKeyOf(claim)
      if (leaders.has(key)) {
        followers.push(claim)
      } else {
        leaders.set(key, claim)
      }
    }
    const blocked = new Map<string, OrderOccurrenceHolder>()
    let pending = [...leaders.values()]
    for (
      let round = 0;
      pending.length > 0 && round < MAX_ADMIT_ROUNDS;
      round++
    ) {
      const reserved = await reserveKeys(pending, tx)
      const contested = pending.filter(
        (claim) => !reserved.has(orderOccurrenceKeyOf(claim)),
      )
      if (contested.length === 0) {
        break
      }
      const { plan, vanished } = await planTakeover(contested, tx)
      await applyTakeover(plan, leaders, tx)
      for (const [key, holder] of plan.blocked) {
        blocked.set(key, holder)
      }
      // A holder deleted between the failed reserve and the lock: the key is free again.
      pending = vanished
      if (round === MAX_ADMIT_ROUNDS - 1 && pending.length > 0) {
        throw new Error("The order occurrence ledger kept changing under admit")
      }
    }

    const refused = new Map<OrderOccurrenceClaim, OrderOccurrenceHolder>()
    for (const [key, claim] of leaders) {
      const holder = blocked.get(key)
      if (holder) {
        refused.set(claim, holder)
      }
    }
    for (const claim of followers) {
      const key = orderOccurrenceKeyOf(claim)
      const leader = leaders.get(key)
      const holder = blocked.get(key) ?? (leader ? holderOf(leader) : undefined)
      if (holder) {
        refused.set(claim, holder)
      }
    }
    return refused
  },

  moveKeyIfReplaceable,
  lockForReissue,

  /** The holder of one key, whatever its state (null when nobody holds it). */
  async findHolder(
    key: OrderOccurrenceKey,
    tx: DatabaseClient = db,
  ): Promise<OrderOccurrenceHolder | null> {
    const table = conversionOrderOccurrenceModel
    const [row] = await tx
      .select()
      .from(table)
      .where(
        and(eq(table.workspaceId, key.workspaceId), keyFilter(table, [key])),
      )
    return row ? holderOf(row) : null
  },

  /**
   * The holders of these keys of one workspace that block a new event (by
   * `orderOccurrenceKeyOf`), in one read: a holder `admit` would take over is left out,
   * so a preview answers what the store would. Takes no locks.
   */
  async findBlockingHolders(
    input: {
      workspaceId: string
      keys: Omit<OrderOccurrenceKey, "workspaceId">[]
    },
    tx: DatabaseClient = db,
  ): Promise<Map<string, OrderOccurrenceHolder>> {
    if (input.keys.length === 0) {
      return new Map()
    }
    const table = conversionOrderOccurrenceModel
    const rows = await tx
      .select()
      .from(table)
      .where(
        and(
          eq(table.workspaceId, input.workspaceId),
          keyFilter(table, input.keys),
        ),
      )
    const states = await loadHolderStates(input.workspaceId, rows, tx, false)

    return new Map(
      rows.flatMap((row) => {
        const state = states.get(stateKeyOf(row))
        return state && holderIsReplaceable(row, state)
          ? []
          : [[orderOccurrenceKeyOf(row), holderOf(row)] as const]
      }),
    )
  },
}
