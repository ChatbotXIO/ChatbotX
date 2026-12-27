import {
  classifyTiktokAdsFailure,
  isTiktokAdsSystemError,
  readTiktokOperationStatuses,
  TIKTOK_STATUS_MAX_IDS,
  TiktokAdsException,
  TiktokAdsTransportError,
  type TiktokOperationStatus,
  type TiktokStatusTarget,
  type TiktokStatusUpdate,
  tiktokStatusEndpointOf,
  tiktokStatusReadEndpointOf,
  updateTiktokEntityStatus,
} from "@chatbotx.io/integration-tiktok-ads"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import { bumpMutationGeneration } from "../ads-analytics/mutation-generation"
import type {
  AdsStatusReadback,
  AdsStatusReader,
  AdsStatusWriteHooks,
  AdsStatusWriteRow,
  AdsStatusWriter,
  CountedBudgetBasis,
} from "../ads-analytics/network-adapter"
import {
  ownStatusOf,
  TIKTOK_LEVEL_OF,
} from "../ads-analytics/tiktok-network-rows"
import {
  chargeTiktokRequest,
  openTiktokThrottleGate,
} from "../ads-analytics/tiktok-read-quota"
import {
  chargedTiktokRead,
  type TiktokReportingAccess,
} from "../ads-analytics/tiktok-reporting-access"
import { logger } from "../logger"
import { bumpAfter, releaseAll, reserveAll } from "./change-slots"
import { codeOfReportFailure, type RefusedCode } from "./refusal"
import { NOT_READ, observedOf, rejectedRow } from "./status-rows"
import { readTiktokLive } from "./tiktok-live"
import { resolveTiktokEntities, type TiktokOwned } from "./tiktok-resolve"
import { pendingTiktokBudgetOf } from "./tiktok-scheduled-budget"

// `ads.updateEntityStatus` for TikTok, from the official v1.3 docs (cited in
// `integrations/tiktok-ads/src/apis/entity-management.ts`); docs only, not
// checked on a real account.

const TARGET_STATUS = {
  active: "ENABLE",
  paused: "DISABLE",
} as const satisfies Record<"active" | "paused", TiktokOperationStatus>

/** An HTTP 429 carries no wait time; a minute is the shortest wait TikTok's per-minute limit asks for. */
const HTTP_THROTTLED_RETRY_SECONDS = 60

/** TikTok codes of "the request was refused" (`4xxxx`: permission, parameter, no such object, throttle). */
const REFUSED_CODE_FLOOR = 40_000
const REFUSED_CODE_CEILING = 50_000

/** What the send of one request came to. */
type SendOutcome =
  | { kind: "answered"; update: TiktokStatusUpdate }
  | { kind: "refused"; refusal: RefusedCode }
  | { kind: "ambiguous" }

/**
 * A failed send, by what it proves:
 * - throttled (40100, 40016, 40133, HTTP 429): the request was refused, the
 *   gate opens (`openTiktokThrottleGate`);
 * - an invalid token or a denied advertiser: refused;
 * - another `4xxxx` code (parameter error, no such object ...): TikTok
 *   refused the request, so nothing was changed (docs only: the docs never
 *   say the non-partial endpoints are atomic, which is why every row is read
 *   back anyway);
 * - a TikTok system error (`5xxxx`), a code outside both ranges, an unusable
 *   body, a timeout, a 5xx or a dropped connection: unknown, the change may
 *   have been made.
 */
export async function outcomeOfSendError(
  error: unknown,
  gate: { appId: string; advertiserId: string; endpoint: string },
): Promise<Exclude<SendOutcome, { kind: "answered" }>> {
  const kind = classifyTiktokAdsFailure(error)
  switch (kind) {
    case "appThrottled":
    case "advertiserThrottled": {
      const retryAfterSeconds = await openTiktokThrottleGate(gate, kind)
      return {
        kind: "refused",
        refusal: {
          code: "throttled",
          ...(retryAfterSeconds === null ? {} : { retryAfterSeconds }),
        },
      }
    }
    case "tokenInvalid":
      return { kind: "refused", refusal: { code: "reconnectRequired" } }
    case "advertiserDenied":
      return { kind: "refused", refusal: { code: "permissionMissing" } }
    default:
      break
  }
  if (error instanceof TiktokAdsException) {
    logger.warn(
      {
        code: error.code,
        requestId: error.requestId,
        endpoint: gate.endpoint,
        advertiserId: gate.advertiserId,
      },
      "TikTok Ads status write failed",
    )
    return !isTiktokAdsSystemError(error) &&
      error.code >= REFUSED_CODE_FLOOR &&
      error.code < REFUSED_CODE_CEILING
      ? { kind: "refused", refusal: { code: "providerRejected" } }
      : { kind: "ambiguous" }
  }
  if (error instanceof TiktokAdsTransportError) {
    logger.warn(
      { status: error.status, endpoint: gate.endpoint },
      "TikTok Ads status write failed",
    )
    return error.status === 429
      ? {
          kind: "refused",
          refusal: {
            code: "throttled",
            retryAfterSeconds: HTTP_THROTTLED_RETRY_SECONDS,
          },
        }
      : { kind: "ambiguous" }
  }
  logger.error({ err: error }, "TikTok Ads status write failed unexpectedly")
  return { kind: "ambiguous" }
}

/** One request of at most 20 ids, counted first (refused at a gate or a full minute without calling TikTok); never retried. */
async function send(input: {
  access: TiktokReportingAccess
  advertiserId: string
  target: TiktokStatusTarget
  ids: string[]
  status: TiktokOperationStatus
}): Promise<SendOutcome> {
  const gate = {
    appId: input.access.appId,
    advertiserId: input.advertiserId,
    endpoint: tiktokStatusEndpointOf(input.target),
  }
  const charge = await chargeTiktokRequest(gate)
  if (!charge.allowed) {
    return {
      kind: "refused",
      refusal: {
        code: "throttled",
        retryAfterSeconds: charge.retryAfterSeconds,
      },
    }
  }
  try {
    return {
      kind: "answered",
      update: await updateTiktokEntityStatus(input.access.accessToken, {
        advertiserId: input.advertiserId,
        target: input.target,
        ids: input.ids,
        status: input.status,
      }),
    }
  } catch (error) {
    return await outcomeOfSendError(error, gate)
  }
}

const chunksOf = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  )

/**
 * The objects' own switch now, one counted read; `ENABLE` / `DISABLE` (or
 * `DELETE`, `FROZEN` ...) by write id. An object TikTok lists as deleted (its
 * secondary status, which an `ENABLE` switch hides) reads as `DELETE`.
 */
async function readStatuses(
  access: TiktokReportingAccess,
  advertiserId: string,
  target: TiktokStatusTarget,
  ids: string[],
): Promise<{ value: Map<string, string | null> } | { failure: RefusedCode }> {
  const read = await chargedTiktokRead({
    access,
    advertiserId,
    endpoint: tiktokStatusReadEndpointOf(target),
    read: (token) =>
      readTiktokOperationStatuses(token, { advertiserId, target, ids }),
  })
  return "failure" in read
    ? { failure: codeOfReportFailure(read.failure) }
    : {
        value: new Map(
          [...read.value].map(([id, status]) => [id, ownStatusOf(status)]),
        ),
      }
}

/** One advertiser's objects of one endpoint family at the level. */
type GroupWrite = {
  workspaceId: string
  countedBudgets?: readonly CountedBudgetBasis[]
  watchedBudgetObjects?: readonly string[]
  access: TiktokReportingAccess
  advertiserId: string
  target: TiktokStatusTarget
  owned: TiktokOwned[]
  status: TiktokOperationStatus
  rows: Map<string, AdsStatusWriteRow>
  prepared: AdsStatusWriteHooks["prepared"]
}

/** Sends the ids in requests of at most 20, in order; the first refusal refuses every id after it too. */
async function sendAll(
  input: GroupWrite,
  ids: string[],
): Promise<Map<string, SendOutcome>> {
  const outcomes = new Map<string, SendOutcome>()
  const writeIdOf = new Map(
    input.owned.map((entry) => [entry.id, entry.writeId]),
  )
  let stopped: SendOutcome | null = null
  for (const part of chunksOf(ids, TIKTOK_STATUS_MAX_IDS)) {
    const outcome: SendOutcome =
      stopped ??
      (await send({
        access: input.access,
        advertiserId: input.advertiserId,
        target: input.target,
        ids: part.map((id) => writeIdOf.get(id) ?? id),
        status: input.status,
      }))
    if (outcome.kind === "refused") {
      stopped = outcome
    }
    for (const id of part) {
      outcomes.set(id, outcome)
    }
  }
  return outcomes
}

/**
 * The owned ids of one advertiser and endpoint family: read now, leave alone
 * what already is at the target, send the rest (counted requests of at most
 * 20), read back, and say per id what was seen. The advertiser's generation
 * moves before the send and after the read-back, so no cache keeps the status
 * from before.
 */
async function updateGroup(input: GroupWrite): Promise<void> {
  const { access, advertiserId, target, owned, status, rows, prepared } = input
  const writeIds = owned.map((entry) => entry.writeId)
  const beforeReadAt = new Date()
  const before = await readStatuses(access, advertiserId, target, writeIds)
  if ("failure" in before) {
    for (const entry of owned) {
      rows.set(entry.id, rejectedRow(entry.id, advertiserId, before.failure))
    }
    return
  }
  const toSend: TiktokOwned[] = []
  for (const entry of owned) {
    const now = before.value.get(entry.writeId)
    if (now === undefined) {
      rows.set(
        entry.id,
        rejectedRow(entry.id, advertiserId, { code: "notFound" }),
      )
    } else if (now === status) {
      const observed = observedOf(now)
      rows.set(entry.id, {
        id: entry.id,
        outcome: "unchanged",
        adAccountId: advertiserId,
        ...observed,
        before: observed,
        observedAt: beforeReadAt,
      })
    } else if (now !== "ENABLE" && now !== "DISABLE") {
      // A deleted or frozen object (`DELETE`, `FROZEN`) cannot be switched.
      rows.set(
        entry.id,
        rejectedRow(entry.id, advertiserId, { code: "providerRejected" }),
      )
    } else {
      toSend.push(entry)
    }
  }
  if (toSend.length === 0) {
    return
  }
  try {
    await bumpMutationGeneration("tiktok", advertiserId)
  } catch (err) {
    logger.warn(
      { err, adAccountId: advertiserId },
      "Ads status write: generation unavailable",
    )
    for (const entry of toSend) {
      rows.set(
        entry.id,
        rejectedRow(entry.id, advertiserId, { code: "providerUnavailable" }),
      )
    }
    return
  }
  const isPrepared = await prepared(
    toSend.map((entry) => ({
      id: entry.id,
      adAccountId: advertiserId,
      before: before.value.get(entry.writeId) ?? null,
    })),
  )
  if (!isPrepared) {
    for (const entry of toSend) {
      rows.set(
        entry.id,
        rejectedRow(entry.id, advertiserId, { code: "providerUnavailable" }),
      )
    }
    return
  }
  try {
    await sendAndReadBack(
      { ...input, owned: toSend },
      new Map(
        toSend.map((entry) => [
          entry.id,
          before.value.get(entry.writeId) ?? null,
        ]),
      ),
    )
  } finally {
    await bumpAfter("tiktok", advertiserId)
  }
}

/** Why a switch-on may not be sent now (budget changes in flight, a counted budget that moved, a read that failed), or null. Fail closed. */
async function switchOnRefusal(
  input: GroupWrite,
  ids: string[],
): Promise<RefusedCode | null> {
  const pending = await pendingTiktokBudgetOf({
    workspaceId: input.workspaceId,
    ids: [...new Set([...ids, ...(input.watchedBudgetObjects ?? [])])],
  })
  if (pending !== "none") {
    return {
      code: pending === "pending" ? "tooSoon" : "providerUnavailable",
    }
  }
  const { access, advertiserId } = input
  for (const counted of input.countedBudgets ?? []) {
    if (counted.adAccountKey !== advertiserId) {
      continue
    }
    const read = await readTiktokLive(
      { access, advertiserId },
      counted.level,
      counted.key,
    )
    if (read.state !== "ok") {
      return { code: "providerUnavailable" }
    }
    const live = read.live.budget
    const isSame =
      live !== null &&
      live.period === counted.period &&
      Number(live.amount) === Number(counted.amount)
    if (!isSame) {
      // The money the guard counted is not what the object holds now.
      return { code: "tooSoon" }
    }
  }
  return null
}

async function sendAndReadBack(
  input: GroupWrite,
  before: Map<string, string | null>,
): Promise<void> {
  const { access, advertiserId, target, owned, rows } = input
  const { held, refused } = await reserveAll(
    "tiktok",
    owned.map((entry) => entry.id),
  )
  for (const [id, refusal] of refused) {
    rows.set(id, rejectedRow(id, advertiserId, refusal))
  }
  // A switch-on is judged by the activation guard on the budgets it counted. With the slot held, look again: a budget change that took the slot before us left its marker, and the live budgets must still be the counted ones.
  if (input.status === "ENABLE" && target.level !== "ad" && held.size > 0) {
    // Nothing was sent: a look that throws refuses, it is never "unverified".
    const refusal = await switchOnRefusal(input, [...held.keys()]).catch(
      (err: unknown): RefusedCode => {
        logger.warn(
          { err, advertiserId },
          "Ads status write: switch-on look failed",
        )
        return { code: "providerUnavailable" }
      },
    )
    if (refusal) {
      for (const [id, reservation] of held) {
        rows.set(id, rejectedRow(id, advertiserId, refusal))
        await reservation.release().catch(() => undefined)
      }
      held.clear()
    }
  }
  const ids = [...held.keys()]
  if (ids.length === 0) {
    return
  }
  let outcomes: Map<string, SendOutcome>
  try {
    outcomes = await sendAll({ ...input, owned }, ids)
  } finally {
    await releaseAll(held)
  }
  const attempted: TiktokOwned[] = []
  for (const entry of owned) {
    const outcome = outcomes.get(entry.id)
    if (outcome === undefined) {
      continue
    }
    if (outcome.kind === "refused") {
      rows.set(entry.id, rejectedRow(entry.id, advertiserId, outcome.refusal))
    } else if (
      outcome.kind === "answered" &&
      outcome.update.failed.includes(entry.writeId)
    ) {
      rows.set(
        entry.id,
        rejectedRow(entry.id, advertiserId, { code: "providerRejected" }),
      )
    } else {
      attempted.push(entry)
    }
  }
  if (attempted.length === 0) {
    return
  }
  const afterReadAt = new Date()
  const after = await readStatuses(
    access,
    advertiserId,
    target,
    attempted.map((entry) => entry.writeId),
  )
  for (const entry of attempted) {
    const outcome = outcomes.get(entry.id)
    const wasDone =
      outcome?.kind === "answered" &&
      outcome.update.updated.includes(entry.writeId)
    const now = "value" in after ? after.value.get(entry.writeId) : undefined
    const prior = before.get(entry.id)
    const shared = {
      id: entry.id,
      adAccountId: advertiserId,
      before: prior === null || prior === undefined ? null : observedOf(prior),
    }
    if (now === undefined || now === null) {
      rows.set(entry.id, {
        ...shared,
        outcome: "unverified",
        ...NOT_READ,
        code: wasDone ? "readBackFailed" : "writeUnconfirmed",
      })
    } else if (wasDone && now === input.status) {
      rows.set(entry.id, {
        ...shared,
        outcome: "updated",
        ...observedOf(now),
        observedAt: afterReadAt,
      })
    } else {
      rows.set(entry.id, {
        ...shared,
        outcome: "unverified",
        ...observedOf(now),
        observedAt: afterReadAt,
        atTarget: now === input.status,
        code: "writeUnconfirmed",
      })
    }
  }
}

/** The owned ids grouped by advertiser and endpoint family, each group in the request's order. */
function groupsOf(
  owned: TiktokOwned[],
  level: AdsLevel,
): {
  advertiserId: string
  target: TiktokStatusTarget
  owned: TiktokOwned[]
}[] {
  const groups = new Map<
    string,
    { advertiserId: string; target: TiktokStatusTarget; owned: TiktokOwned[] }
  >()
  for (const entry of owned) {
    const key = `${entry.advertiserId}:${entry.smartPlus}`
    const group = groups.get(key) ?? {
      advertiserId: entry.advertiserId,
      target: { level: TIKTOK_LEVEL_OF[level], smartPlus: entry.smartPlus },
      owned: [],
    }
    group.owned.push(entry)
    groups.set(key, group)
  }
  return [...groups.values()]
}

/**
 * `ads.updateEntityStatus` for TikTok: every id resolved to one advertiser of
 * the workspace's connection at the level first (`resolveTiktokEntities`; a
 * malformed, foreign, wrong-level or legacy Smart+ id is refused without any
 * write), then per advertiser and endpoint family (ordinary or Upgraded
 * Smart+) requests of at most 20 ids to `/campaign/status/update/`,
 * `/adgroup/status/update/` (our ad set) or `/ad/status/update/`, or their
 * `/smart_plus/` versions, `operation_status` `ENABLE` or `DISABLE` only. A
 * campaign turned off keeps the own status of its ad groups and ads. Never
 * retried; one result per id, in the request's order, each settled for the
 * audit.
 */
export const writeTiktokEntityStatus: AdsStatusWriter = async (
  input,
  { settled, prepared, countedBudgets, watchedBudgetObjects },
) => {
  const resolution = await resolveTiktokEntities(input)
  const rows = new Map<string, AdsStatusWriteRow>()
  const refusedRows = [...resolution.refused].map(([id, refusal]) =>
    rejectedRow(id, null, refusal),
  )
  for (const row of refusedRows) {
    rows.set(row.id, row)
  }
  await settled(refusedRows)
  const { access } = resolution
  if (access) {
    for (const group of groupsOf(resolution.owned, input.level)) {
      try {
        await updateGroup({
          ...group,
          workspaceId: input.workspaceId,
          countedBudgets,
          watchedBudgetObjects,
          access,
          status: TARGET_STATUS[input.status],
          rows,
          prepared,
        })
      } catch (err) {
        logger.error(
          { err, adAccountId: group.advertiserId },
          "Ads status write: advertiser failed midway; its writes may have been sent",
        )
        for (const entry of group.owned) {
          if (!rows.has(entry.id)) {
            rows.set(entry.id, {
              id: entry.id,
              outcome: "unverified",
              adAccountId: group.advertiserId,
              ...NOT_READ,
              code: "writeUnconfirmed",
              before: null,
            })
          }
        }
      } finally {
        await settled(group.owned.flatMap((entry) => rows.get(entry.id) ?? []))
      }
    }
  }
  return input.ids.map(
    (id) =>
      rows.get(id) ?? rejectedRow(id, null, { code: "providerUnavailable" }),
  )
}

/**
 * The recovery job's read of TikTok objects: the same resolution as the
 * writer, one counted read per advertiser and endpoint family, nothing sent.
 * An id TikTok does not list is `missing`; every id of a failed read is
 * `failed`.
 */
export const readTiktokEntityStatuses: AdsStatusReader = async (input) => {
  const resolution = await resolveTiktokEntities(input)
  const answers = new Map<string, AdsStatusReadback>()
  for (const id of resolution.refused.keys()) {
    answers.set(id, { id, state: "failed", adAccountId: null })
  }
  const { access } = resolution
  if (access) {
    const target = TARGET_STATUS[input.status]
    for (const group of groupsOf(resolution.owned, input.level)) {
      const read = await readStatuses(
        access,
        group.advertiserId,
        group.target,
        group.owned.map((entry) => entry.writeId),
      )
      for (const entry of group.owned) {
        const now = "value" in read ? read.value.get(entry.writeId) : undefined
        if (!("value" in read)) {
          answers.set(entry.id, {
            id: entry.id,
            state: "failed",
            adAccountId: group.advertiserId,
          })
        } else if (now === undefined || now === null) {
          answers.set(entry.id, {
            id: entry.id,
            state: "missing",
            adAccountId: group.advertiserId,
          })
        } else {
          answers.set(entry.id, {
            id: entry.id,
            state: "found",
            adAccountId: group.advertiserId,
            configuredStatus: now,
            atTarget: now === target,
          })
        }
      }
    }
  }
  return input.ids.map(
    (id) => answers.get(id) ?? { id, state: "failed", adAccountId: null },
  )
}
