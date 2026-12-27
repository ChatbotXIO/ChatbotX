import {
  type AdsProviderErrorCategory,
  classifyAdsProviderError,
  FacebookAdsException,
  listAccountAdSets,
  listAccountCampaigns,
  listAdsByIds,
  META_STATUS,
  updateAdSetStatus,
  updateAdStatus,
  updateCampaignStatus,
} from "@chatbotx.io/integration-facebook-ads"
import { mapWithConcurrency } from "@chatbotx.io/utils"
import {
  type ReadResult,
  type ReadScope,
  readThroughCandidates,
} from "../ads-analytics/ad-performance-report-reads"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import { bumpMutationGeneration } from "../ads-analytics/mutation-generation"
import type {
  AdsStatusReadback,
  AdsStatusReader,
  AdsStatusWriteHooks,
  AdsStatusWriteRow,
  AdsStatusWriter,
} from "../ads-analytics/network-adapter"
import { openAdsThrottleGate } from "../ads-analytics/throttle-gate"
import { toMetaEntityStatus } from "../ads-sync/status-map"
import { logger } from "../logger"
import {
  byAccount,
  codeOfReadFailure,
  resolveMetaEntities,
} from "./meta-resolve"
import {
  OBJECT_CHANGE_INTERVAL_SECONDS,
  type Reservation,
  reserveObjectChange,
} from "./reservation"
import type { EntityStatusCode, UpdateEntityStatusInput } from "./schema"
import {
  chargeMetaPoints,
  META_READ_POINTS,
  META_WRITE_POINTS,
} from "./write-admission"

/** Writes of one account sent at once (Meta: 100 changes a second, 9,000 points per 5 minutes). */
const WRITES_AT_ONCE = 5

type Observed = {
  configuredStatus: string | null
  effectiveStatus: string | null
}
type MetaStatus = (typeof META_STATUS)[keyof typeof META_STATUS]

const TARGET_STATUS = {
  active: META_STATUS.active,
  paused: META_STATUS.paused,
} as const satisfies Record<UpdateEntityStatusInput["status"], MetaStatus>

const NOT_READ = { configuredStatus: null, effectiveStatus: null } as const

/**
 * The objects' statuses now, from the account's own edge, never a cache:
 * ads by id (`listAdsByIds`), campaigns and ad sets from the account list
 * (no confirmed by-id filter on those edges). `complete` is false when the
 * list was cut, so a missing id is not proof it is gone.
 */
async function readStatuses(
  scope: ReadScope,
  level: AdsLevel,
  ids: readonly string[],
): Promise<ReadResult<{ observed: Map<string, Observed>; complete: boolean }>> {
  const wanted = new Set(ids)
  await chargeMetaPoints({
    adAccountId: scope.adAccountId,
    points: META_READ_POINTS,
    enforce: false,
  })
  const read = await readThroughCandidates(scope, {
    businessUseCase: "ads_management",
    read: async (accessToken, shouldStop) => {
      const adAccountId = scope.adAccountId
      if (level === "ad") {
        const ads = await listAdsByIds({
          accessToken,
          adAccountId,
          adIds: [...wanted],
          shouldStop,
        })
        return {
          rows: ads.map((ad) => ({
            id: ad.id,
            configuredStatus: ad.status ?? null,
            effectiveStatus: ad.effective_status ?? null,
          })),
          complete: true,
        }
      }
      const list = await (level === "campaign"
        ? listAccountCampaigns({ accessToken, adAccountId, shouldStop })
        : listAccountAdSets({ accessToken, adAccountId, shouldStop }))
      return { rows: list.data, complete: !list.truncated }
    },
  })
  if (read.status !== "ok") {
    return read
  }
  return {
    status: "ok",
    value: {
      observed: new Map(
        read.value.rows
          .filter((row) => wanted.has(row.id))
          .map((row) => [
            row.id,
            {
              configuredStatus: row.configuredStatus,
              effectiveStatus: row.effectiveStatus,
            },
          ]),
      ),
      complete: read.value.complete,
    },
  }
}

function sendStatus(
  level: AdsLevel,
  id: string,
  accessToken: string,
  status: MetaStatus,
): Promise<void> {
  switch (level) {
    case "campaign":
      return updateCampaignStatus({ accessToken, campaignId: id, status })
    case "adSet":
      return updateAdSetStatus({ accessToken, adSetId: id, status })
    case "ad":
      return updateAdStatus({ accessToken, adId: id, status })
    default:
      return level satisfies never
  }
}

/** What one send came to: sent, refused with proof nothing changed, or unknown. */
export type SendOutcome<Code extends string = EntityStatusCode> =
  | { kind: "sent" }
  | { kind: "ambiguous" }
  | {
      kind: "refused"
      code: Code
      retryAfterSeconds?: number
      /** False when the object's 30 s slot stays taken (Meta said too soon). */
      releasable: boolean
    }

/** Failover moves to the next connection only on these: the send was refused before anything changed. */
export const FAILOVER_CATEGORIES: ReadonlySet<AdsProviderErrorCategory> =
  new Set(["tokenInvalid", "permissionMissing"])

export const isTooSoon = (error: unknown): boolean =>
  error instanceof FacebookAdsException &&
  String(error.code) === "613" &&
  String(error.subCode) === "4841018"

/**
 * Meta's answer to a refused send. Too soon (613 / 4841018) is the object's
 * own limit: it opens no account gate. Other throttles open their gate and
 * prove nothing changed, as does a refused request. A transport error or a
 * server error leaves the change unknown: never retried, read back.
 */
export async function outcomeOfSendError(
  scope: ReadScope,
  error: unknown,
): Promise<SendOutcome> {
  if (isTooSoon(error)) {
    return {
      kind: "refused",
      code: "tooSoon",
      retryAfterSeconds: OBJECT_CHANGE_INTERVAL_SECONDS,
      releasable: false,
    }
  }
  if (!(error instanceof FacebookAdsException)) {
    return { kind: "ambiguous" }
  }
  const { category, retryAfterSeconds } = classifyAdsProviderError(error)
  switch (category) {
    case "accountThrottled":
    case "appThrottled":
      await openAdsThrottleGate({
        target: {
          kind: "account",
          adAccountId: scope.adAccountId,
          businessUseCase: "ads_management",
        },
        error,
      })
      return {
        kind: "refused",
        code: "throttled",
        ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
        releasable: true,
      }
    case "providerUnavailable":
      return { kind: "ambiguous" }
    case "permissionMissing":
      return { kind: "refused", code: "permissionMissing", releasable: true }
    case "tokenInvalid":
      return { kind: "refused", code: "reconnectRequired", releasable: true }
    case "dataTooLarge":
    case "invalidRequest":
      return { kind: "refused", code: "providerRejected", releasable: true }
    default:
      return category satisfies never
  }
}

/** One send through the account's connections; a dead token or a missing permission tries the next one, nothing else is retried. */
export async function send(
  scope: ReadScope,
  sendWith: (accessToken: string) => Promise<void>,
): Promise<SendOutcome> {
  const read = await readThroughCandidates<SendOutcome>(scope, {
    businessUseCase: "ads_management",
    read: async (accessToken) => {
      try {
        await sendWith(accessToken)
        return { kind: "sent" }
      } catch (error) {
        if (
          error instanceof FacebookAdsException &&
          !isTooSoon(error) &&
          FAILOVER_CATEGORIES.has(classifyAdsProviderError(error).category)
        ) {
          throw error
        }
        return await outcomeOfSendError(scope, error)
      }
    },
  })
  return read.status === "ok"
    ? read.value
    : { kind: "refused", ...codeOfReadFailure(read), releasable: true }
}

const rejected = (
  id: string,
  adAccountId: string | null,
  code: EntityStatusCode,
  retryAfterSeconds?: number,
): AdsStatusWriteRow => ({
  id,
  outcome: "rejected",
  adAccountId,
  ...NOT_READ,
  code,
  ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  before: null,
})

/** Moves the account's generation after the write; a failure is logged (the caches then expire on their own TTL). */
async function bumpAfter(adAccountId: string): Promise<void> {
  try {
    await bumpMutationGeneration("meta", adAccountId)
  } catch (err) {
    logger.error(
      { err, adAccountId },
      "Ads status write: mutation generation not moved after the write",
    )
  }
}

/**
 * One object's write: its 30 s slot is taken right before the send (never for
 * a whole batch up front, where the last objects' slots could run out before
 * their turn), held while the send is in flight, and counted again from the
 * end of the send once something may have changed. A busy or unreachable
 * store refuses the object; a refusal that proves nothing changed frees it.
 */
export async function reserveAndSend<Code extends string = EntityStatusCode>(
  scope: ReadScope,
  id: string,
  sendWith: (accessToken: string) => Promise<void>,
  /** Runs once the object's slot is held, right before the send: a refusal ends it without a send (the slot is freed). */
  beforeSend?: () => Promise<Extract<
    SendOutcome<Code>,
    { kind: "refused" }
  > | null>,
): Promise<SendOutcome<Code | EntityStatusCode>> {
  const points = await chargeMetaPoints({
    adAccountId: scope.adAccountId,
    points: META_WRITE_POINTS,
    enforce: true,
  })
  if (!points.allowed) {
    return {
      kind: "refused",
      code: "throttled",
      retryAfterSeconds: points.retryAfterSeconds,
      releasable: true,
    }
  }
  let reservation: Reservation
  try {
    reservation = await reserveObjectChange("meta", id)
  } catch (err) {
    logger.warn({ err, id }, "Ads status write: change slot unavailable")
    return { kind: "refused", code: "providerUnavailable", releasable: false }
  }
  if (reservation.kind === "busy") {
    return {
      kind: "refused",
      code: "tooSoon",
      retryAfterSeconds: reservation.retryAfterSeconds,
      releasable: false,
    }
  }
  let outcome: SendOutcome<Code | EntityStatusCode>
  try {
    outcome = (await beforeSend?.()) ?? (await send(scope, sendWith))
  } catch {
    // `send` never throws by design; a throw is an unknown outcome.
    outcome = { kind: "ambiguous" }
  }
  // A refusal that proves nothing changed frees the slot; anything else
  // (a send, an unknown outcome, or Meta's own "too soon") stops renewing and
  // starts the 30 s cooldown, so the slot always ends.
  if (outcome.kind === "refused" && outcome.releasable) {
    await reservation.release().catch(() => undefined)
  } else {
    await reservation.restart().catch((err: unknown) => {
      logger.warn({ err, id }, "Ads status write: change slot not restarted")
    })
  }
  return outcome
}

/**
 * One account's ids: read now, leave alone what already is at the target,
 * send the rest (each under its own slot), read back, and say per id what was seen. The
 * account's generation moves before the first send and after the read-back,
 * so no cache keeps the status from before.
 */
async function updateAccount(input: {
  scope: ReadScope
  adAccountId: string
  level: AdsLevel
  ids: string[]
  status: MetaStatus
  rows: Map<string, AdsStatusWriteRow>
  prepared: AdsStatusWriteHooks["prepared"]
}): Promise<void> {
  const { scope, adAccountId, level, ids, status, rows, prepared } = input
  const beforeReadAt = new Date()
  const before = await readStatuses(scope, level, ids)
  if (before.status !== "ok") {
    const { code, retryAfterSeconds } = codeOfReadFailure(before)
    for (const id of ids) {
      rows.set(id, rejected(id, adAccountId, code, retryAfterSeconds))
    }
    return
  }
  const toSend: string[] = []
  for (const id of ids) {
    const observed = before.value.observed.get(id)
    if (!observed && before.value.complete) {
      rows.set(id, rejected(id, adAccountId, "notFound"))
    } else if (observed?.configuredStatus === status) {
      rows.set(id, {
        id,
        outcome: "unchanged",
        adAccountId,
        ...observed,
        before: observed,
        observedAt: beforeReadAt,
      })
    } else {
      toSend.push(id)
    }
  }
  if (toSend.length === 0) {
    return
  }
  try {
    await bumpMutationGeneration("meta", adAccountId)
  } catch (err) {
    logger.warn(
      { err, adAccountId },
      "Ads status write: generation unavailable",
    )
    for (const id of toSend) {
      rows.set(id, rejected(id, adAccountId, "providerUnavailable"))
    }
    return
  }
  const isPrepared = await prepared(
    toSend.map((id) => ({
      id,
      adAccountId,
      before: before.value.observed.get(id)?.configuredStatus ?? null,
    })),
  )
  if (!isPrepared) {
    for (const id of toSend) {
      rows.set(id, rejected(id, adAccountId, "providerUnavailable"))
    }
    return
  }
  try {
    await sendAndReadBack({
      scope,
      adAccountId,
      level,
      status,
      ids: toSend,
      before: before.value.observed,
      rows,
    })
  } finally {
    await bumpAfter(adAccountId)
  }
}

async function sendAndReadBack(input: {
  scope: ReadScope
  adAccountId: string
  level: AdsLevel
  status: MetaStatus
  ids: string[]
  before: Map<string, Observed>
  rows: Map<string, AdsStatusWriteRow>
}): Promise<void> {
  const { scope, adAccountId, level, status, ids, before, rows } = input
  const settled = await mapWithConcurrency(ids, WRITES_AT_ONCE, (id) =>
    reserveAndSend(scope, id, (accessToken) =>
      sendStatus(level, id, accessToken, status),
    ),
  )
  const attempted: string[] = []
  const outcomes = new Map<string, SendOutcome>()
  for (const [index, id] of ids.entries()) {
    const result = settled[index]
    // `reserveAndSend` never throws by design; a throw is an unknown outcome.
    const outcome: SendOutcome =
      result?.status === "fulfilled" ? result.value : { kind: "ambiguous" }
    outcomes.set(id, outcome)
    if (outcome.kind === "refused") {
      rows.set(
        id,
        rejected(id, adAccountId, outcome.code, outcome.retryAfterSeconds),
      )
      continue
    }
    attempted.push(id)
  }
  if (attempted.length === 0) {
    return
  }
  const afterReadAt = new Date()
  const after = await readStatuses(scope, level, attempted)
  for (const id of attempted) {
    const wasSent = outcomes.get(id)?.kind === "sent"
    const observed =
      after.status === "ok" ? after.value.observed.get(id) : undefined
    const shared = {
      id,
      adAccountId,
      before: before.get(id) ?? null,
      retryAfterSeconds: OBJECT_CHANGE_INTERVAL_SECONDS,
    }
    const observedAt = observed ? { observedAt: afterReadAt } : {}
    if (!observed) {
      rows.set(id, {
        ...shared,
        outcome: "unverified",
        ...NOT_READ,
        code: wasSent ? "readBackFailed" : "writeUnconfirmed",
      })
    } else if (wasSent && observed.configuredStatus === status) {
      rows.set(id, {
        ...shared,
        outcome: "updated",
        ...observed,
        ...observedAt,
      })
    } else {
      rows.set(id, {
        ...shared,
        outcome: "unverified",
        ...observed,
        ...observedAt,
        atTarget: observed.configuredStatus === status,
        code: "writeUnconfirmed",
      })
    }
  }
}

/**
 * `ads.updateEntityStatus` for Meta (`POST /<id>` `status=ACTIVE|PAUSED`):
 * every id resolved to the workspace's own account at the level first
 * (`resolveMetaEntities`; a foreign, wrong-level or unproven id is refused
 * without any write), then each account in turn. Only the object's own switch
 * is sent: a campaign turned off keeps the switches of its ad sets and ads,
 * whose delivery then reads `CAMPAIGN_PAUSED` on Meta. Never retried
 * automatically; one result per id, in the request's order. Each account's
 * rows go to `settled` once its writes are done; an account that throws
 * leaves its unanswered ids `unverified` and the next accounts still run.
 */
export const updateMetaEntityStatus: AdsStatusWriter = async (
  input,
  { settled, prepared },
) => {
  const resolution = await resolveMetaEntities(input)
  const rows = new Map<string, AdsStatusWriteRow>()
  const refused = [...resolution.refused].map(([id, code]) =>
    rejected(id, null, code),
  )
  for (const row of refused) {
    rows.set(row.id, row)
  }
  await settled(refused)
  for (const group of byAccount(resolution)) {
    const adAccountId = group.account.id
    try {
      await updateAccount({
        scope: group.scope,
        adAccountId,
        level: input.level,
        ids: group.ids,
        status: TARGET_STATUS[input.status],
        rows,
        prepared,
      })
    } catch (err) {
      logger.error(
        { err, adAccountId },
        "Ads status write: account failed midway; its writes may have been sent",
      )
      for (const id of group.ids) {
        if (!rows.has(id)) {
          rows.set(id, {
            id,
            outcome: "unverified",
            adAccountId,
            ...NOT_READ,
            code: "writeUnconfirmed",
            retryAfterSeconds: OBJECT_CHANGE_INTERVAL_SECONDS,
            before: null,
          })
        }
      }
    } finally {
      await settled(group.ids.flatMap((id) => rows.get(id) ?? []))
    }
  }
  return input.ids.map(
    (id) => rows.get(id) ?? rejected(id, null, "providerUnavailable"),
  )
}

/**
 * The recovery job's read of Meta objects: the same resolution as the writer,
 * one read per account, nothing sent. An id the account list cannot place, or
 * whose account could not be read, is `failed`; an id the complete read does
 * not list is `missing`.
 */
export const readMetaEntityStatuses: AdsStatusReader = async (input) => {
  const resolution = await resolveMetaEntities(input)
  const target = TARGET_STATUS[input.status]
  const answers = new Map<string, AdsStatusReadback>()
  for (const id of resolution.refused.keys()) {
    answers.set(id, { id, state: "failed", adAccountId: null })
  }
  for (const group of byAccount(resolution)) {
    const read = await readStatuses(group.scope, input.level, group.ids)
    for (const id of group.ids) {
      const observed =
        read.status === "ok" ? read.value.observed.get(id) : undefined
      if (read.status !== "ok") {
        answers.set(id, { id, state: "failed", adAccountId: group.account.id })
      } else if (observed) {
        answers.set(id, {
          id,
          state: "found",
          adAccountId: group.account.id,
          configuredStatus: observed.configuredStatus,
          atTarget: observed.configuredStatus === target,
        })
      } else {
        answers.set(id, {
          id,
          state: read.value.complete ? "missing" : "failed",
          adAccountId: group.account.id,
        })
      }
    }
  }
  return input.ids.map(
    (id) => answers.get(id) ?? { id, state: "failed", adAccountId: null },
  )
}

/** What a Meta status read-back sets in the inventory: the columns its inventory reader reads from the same fields. */
export const metaInventoryStatusFields = (observed: Observed) =>
  // A read-back without the delivery status (the recovery job reads the own
  // switch only) never writes an empty delivery status or a status derived from the switch alone.
  observed.effectiveStatus === null
    ? { configuredStatus: observed.configuredStatus }
    : {
        configuredStatus: observed.configuredStatus,
        effectiveStatus: observed.effectiveStatus,
        providerStatus: observed.effectiveStatus,
        status: toMetaEntityStatus(
          observed.effectiveStatus,
          observed.configuredStatus,
        ),
      }
