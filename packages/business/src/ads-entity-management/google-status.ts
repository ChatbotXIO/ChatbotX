import {
  classifyGoogleAdsFailure,
  GOOGLE_ADS_ENTITY_STATUS,
  type GoogleAdsEntityStatus,
  GoogleAdsException,
  type GoogleAdsOperationError,
  type GoogleAdsStatusMutateResult,
  integration as integrationGoogleAds,
} from "@chatbotx.io/integration-google-ads"
import { AuthRefreshException, isTerminalAuthFailure } from "@chatbotx.io/sdk"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import { GOOGLE_LEVEL_OF } from "../ads-analytics/google-network-rows"
import { chargeGoogleReadQuota } from "../ads-analytics/google-read-quota"
import {
  chargedGoogleRead,
  type GoogleCall,
  googleActionContextOf,
} from "../ads-analytics/google-reporting-access"
import { bumpMutationGeneration } from "../ads-analytics/mutation-generation"
import type {
  AdsStatusReadback,
  AdsStatusReader,
  AdsStatusWriteHooks,
  AdsStatusWriteRow,
  AdsStatusWriter,
} from "../ads-analytics/network-adapter"
import { logger } from "../logger"
import { bumpAfter, releaseAll, reserveAll } from "./change-slots"
import { resolveGoogleEntities } from "./google-resolve"
import { codeOfReportFailure, type RefusedCode } from "./refusal"
import { NOT_READ, observedOf, rejectedRow } from "./status-rows"

// `ads.updateEntityStatus` for Google, from the official v25 docs (cited in
// `integrations/google-ads/src/apis/entity-management.ts`); docs only, not
// checked on a real account.

/** Google answered that the project's daily operations are used up: try again in an hour. */
const GOOGLE_THROTTLED_RETRY_SECONDS = 60 * 60

const TARGET_STATUS = GOOGLE_ADS_ENTITY_STATUS satisfies Record<
  "active" | "paused",
  GoogleAdsEntityStatus
>

/** The objects' own status now, one counted SearchStream; Google's `ENABLED` / `PAUSED` / … by id. */
async function readStatuses(
  call: GoogleCall,
  level: AdsLevel,
  ids: string[],
): Promise<{ value: Map<string, string> } | { failure: RefusedCode }> {
  try {
    const read = await chargedGoogleRead({
      ...call,
      read: async () =>
        integrationGoogleAds.runAction("getEntityStatuses", {
          ctx: await googleActionContextOf(call),
          props: {
            developerToken: call.token.developerToken,
            customerId: call.integration.customerId,
            level: GOOGLE_LEVEL_OF[level],
            ids,
          },
        }),
    })
    return "failure" in read
      ? { failure: codeOfReportFailure(read.failure) }
      : { value: new Map(Object.entries(read.value)) }
  } catch (err) {
    logger.warn({ err }, "Google Ads status read failed")
    return { failure: { code: "providerUnavailable" } }
  }
}

/** What the mutate request as a whole came to. */
type SendOutcome =
  | { kind: "answered"; results: GoogleAdsStatusMutateResult[] }
  | { kind: "refused"; refusal: RefusedCode }
  | { kind: "ambiguous" }

/**
 * A mutate that failed outside its operations. With `partialFailure`, Google
 * answers an error at the request level only when it is outside the
 * operations (auth, quota, …), so a 4xx answer proves nothing was changed;
 * a 5xx, a timeout or a dropped connection leaves it unknown (docs:
 * MutateCampaignsResponse.partial_failure_error, v25).
 */
function outcomeOfSendError(error: unknown): SendOutcome {
  if (isTerminalAuthFailure(error)) {
    return { kind: "refused", refusal: { code: "reconnectRequired" } }
  }
  if (error instanceof AuthRefreshException) {
    // The token refresh failed before anything was sent.
    return { kind: "refused", refusal: { code: "providerUnavailable" } }
  }
  if (!(error instanceof GoogleAdsException)) {
    return { kind: "ambiguous" }
  }
  if (
    error.httpStatusCode === 429 ||
    error.apiStatus === "RESOURCE_EXHAUSTED"
  ) {
    return {
      kind: "refused",
      refusal: {
        code: "throttled",
        retryAfterSeconds: GOOGLE_THROTTLED_RETRY_SECONDS,
      },
    }
  }
  if (error.httpStatusCode >= 500 || error.httpStatusCode === 408) {
    return { kind: "ambiguous" }
  }
  const cause = classifyGoogleAdsFailure(error)
  if (cause === "credentials_invalid" || cause === "scope_missing") {
    return { kind: "refused", refusal: { code: "reconnectRequired" } }
  }
  if (cause === "permission_denied" || cause === "no_ads_account") {
    return { kind: "refused", refusal: { code: "permissionMissing" } }
  }
  return { kind: "refused", refusal: { code: "providerRejected" } }
}

/**
 * One operation's error (`GoogleAdsFailure.errors[].error_code`): the
 * operation was not carried out. Quota errors say wait; authorization says
 * the connection lacks the right; the rest is Google refusing the change
 * (e.g. `databaseError: CONCURRENT_MODIFICATION`, which Google says to retry:
 * https://developers.google.com/google-ads/api/reference/rpc/v25/DatabaseErrorEnum.DatabaseError).
 */
function refusalOfOperation(error: GoogleAdsOperationError): RefusedCode {
  switch (error.category) {
    case "quotaError":
      return {
        code: "throttled",
        retryAfterSeconds: GOOGLE_THROTTLED_RETRY_SECONDS,
      }
    case "authorizationError":
      return { code: "permissionMissing" }
    case "authenticationError":
      return { code: "reconnectRequired" }
    default:
      return { code: "providerRejected" }
  }
}

/** The one mutate request of the batch; never retried. */
async function send(
  call: GoogleCall,
  level: AdsLevel,
  ids: string[],
  status: GoogleAdsEntityStatus,
): Promise<SendOutcome> {
  try {
    // A write is never replayed: after a 401 the SDK would send it again
    // with a refreshed token, and the first send may have been applied.
    const results = await integrationGoogleAds.runAction(
      "updateEntityStatus",
      {
        ctx: await googleActionContextOf(call),
        props: {
          developerToken: call.token.developerToken,
          customerId: call.integration.customerId,
          level: GOOGLE_LEVEL_OF[level],
          ids,
          status,
        },
      },
      { replayOnAuthFailure: false },
    )
    return { kind: "answered", results }
  } catch (error) {
    return outcomeOfSendError(error)
  }
}

type AccountWrite = {
  call: GoogleCall
  level: AdsLevel
  ids: string[]
  status: GoogleAdsEntityStatus
  rows: Map<string, AdsStatusWriteRow>
  prepared: AdsStatusWriteHooks["prepared"]
}

/**
 * The owned ids: read now, leave alone what already is at the target, send
 * the rest in one counted mutate (one quota operation per object, refused at
 * the daily cap without calling Google), read back, and say per id what was
 * seen. The account's generation moves before the send and after the
 * read-back, so no cache keeps the status from before.
 */
async function updateAccount(input: AccountWrite): Promise<void> {
  const { call, level, ids, status, rows, prepared } = input
  const adAccountId = call.integration.customerId
  const beforeReadAt = new Date()
  const before = await readStatuses(call, level, ids)
  if ("failure" in before) {
    for (const id of ids) {
      rows.set(id, rejectedRow(id, adAccountId, before.failure))
    }
    return
  }
  const toSend: string[] = []
  for (const id of ids) {
    const now = before.value.get(id)
    if (now === undefined) {
      rows.set(id, rejectedRow(id, adAccountId, { code: "notFound" }))
    } else if (now === status) {
      const observed = observedOf(now)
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
    await bumpMutationGeneration("google", adAccountId)
  } catch (err) {
    logger.warn(
      { err, adAccountId },
      "Ads status write: generation unavailable",
    )
    for (const id of toSend) {
      rows.set(
        id,
        rejectedRow(id, adAccountId, { code: "providerUnavailable" }),
      )
    }
    return
  }
  const isPrepared = await prepared(
    toSend.map((id) => ({
      id,
      adAccountId,
      before: before.value.get(id) ?? null,
    })),
  )
  if (!isPrepared) {
    for (const id of toSend) {
      rows.set(
        id,
        rejectedRow(id, adAccountId, { code: "providerUnavailable" }),
      )
    }
    return
  }
  try {
    await sendAndReadBack({ ...input, ids: toSend, before: before.value })
  } finally {
    await bumpAfter("google", adAccountId)
  }
}

async function sendAndReadBack(
  input: AccountWrite & { before: Map<string, string> },
): Promise<void> {
  const { call, level, status, rows, before } = input
  const adAccountId = call.integration.customerId
  const { held, refused } = await reserveAll("google", input.ids)
  for (const [id, refusal] of refused) {
    rows.set(id, rejectedRow(id, adAccountId, refusal))
  }
  const ids = [...held.keys()]
  if (ids.length === 0) {
    return
  }
  let outcome: SendOutcome
  try {
    const quota = await chargeGoogleReadQuota({
      credentialId: call.token.credentialId,
      accessLevel: call.token.accessLevel,
      workspaceId: call.workspaceId,
      operations: ids.length,
    })
    outcome = quota.allowed
      ? await send(call, level, ids, status)
      : {
          kind: "refused",
          refusal: {
            code: "throttled",
            retryAfterSeconds: quota.retryAfterSeconds,
          },
        }
  } finally {
    await releaseAll(held)
  }
  if (outcome.kind === "refused") {
    for (const id of ids) {
      rows.set(id, rejectedRow(id, adAccountId, outcome.refusal))
    }
    return
  }
  const answers = new Map(
    outcome.kind === "answered"
      ? outcome.results.map((result) => [result.id, result])
      : [],
  )
  const attempted: string[] = []
  for (const id of ids) {
    const answer = answers.get(id)
    if (answer?.kind === "failed") {
      rows.set(
        id,
        rejectedRow(id, adAccountId, refusalOfOperation(answer.error)),
      )
    } else {
      attempted.push(id)
    }
  }
  if (attempted.length === 0) {
    return
  }
  const afterReadAt = new Date()
  const after = await readStatuses(call, level, attempted)
  for (const id of attempted) {
    const wasDone = answers.get(id)?.kind === "done"
    const now = "value" in after ? after.value.get(id) : undefined
    const prior = before.get(id)
    const shared = {
      id,
      adAccountId,
      before: prior === undefined ? null : observedOf(prior),
    }
    if (now === undefined) {
      rows.set(id, {
        ...shared,
        outcome: "unverified",
        ...NOT_READ,
        code: wasDone ? "readBackFailed" : "writeUnconfirmed",
      })
    } else if (wasDone && now === status) {
      rows.set(id, {
        ...shared,
        outcome: "updated",
        ...observedOf(now),
        observedAt: afterReadAt,
      })
    } else {
      rows.set(id, {
        ...shared,
        outcome: "unverified",
        ...observedOf(now),
        observedAt: afterReadAt,
        atTarget: now === status,
        code: "writeUnconfirmed",
      })
    }
  }
}

/**
 * `ads.updateEntityStatus` for Google: every id resolved to the workspace's
 * one connected account at the level first (`resolveGoogleEntities`; a
 * malformed, foreign or wrong-level id is refused without any write), then
 * one partial-failure mutate per level: `campaigns:mutate`,
 * `adGroups:mutate` (our ad set) or `adGroupAds:mutate` (our ad, id
 * `adGroupId~adId`), `status` `ENABLED` or `PAUSED` only. A campaign turned
 * off keeps the own status of its ad groups and ads. Never retried; one
 * result per id, in the request's order, each settled for the audit.
 */
export const updateGoogleEntityStatus: AdsStatusWriter = async (
  input,
  { settled, prepared },
) => {
  const resolution = await resolveGoogleEntities(input)
  const rows = new Map<string, AdsStatusWriteRow>()
  const refused = [...resolution.refused].map(([id, refusal]) =>
    rejectedRow(id, null, refusal),
  )
  for (const row of refused) {
    rows.set(row.id, row)
  }
  await settled(refused)
  const { call } = resolution
  if (call) {
    const adAccountId = call.integration.customerId
    try {
      await updateAccount({
        call,
        level: input.level,
        ids: resolution.owned,
        status: TARGET_STATUS[input.status],
        rows,
        prepared,
      })
    } catch (err) {
      logger.error(
        { err, adAccountId },
        "Ads status write: account failed midway; its writes may have been sent",
      )
      for (const id of resolution.owned) {
        if (!rows.has(id)) {
          rows.set(id, {
            id,
            outcome: "unverified",
            adAccountId,
            ...NOT_READ,
            code: "writeUnconfirmed",
            before: null,
          })
        }
      }
    } finally {
      await settled(resolution.owned.flatMap((id) => rows.get(id) ?? []))
    }
  }
  return input.ids.map(
    (id) =>
      rows.get(id) ?? rejectedRow(id, null, { code: "providerUnavailable" }),
  )
}

/**
 * The recovery job's read of Google objects: the same resolution as the
 * writer and one counted read, nothing sent. An id Google does not list is
 * `missing`; every id of a failed read is `failed`.
 */
export const readGoogleEntityStatuses: AdsStatusReader = async (input) => {
  const resolution = await resolveGoogleEntities(input)
  const answers = new Map<string, AdsStatusReadback>()
  for (const id of resolution.refused.keys()) {
    answers.set(id, { id, state: "failed", adAccountId: null })
  }
  const { call } = resolution
  if (call) {
    const adAccountId = call.integration.customerId
    const read = await readStatuses(call, input.level, resolution.owned)
    const target = TARGET_STATUS[input.status]
    for (const id of resolution.owned) {
      const now = "value" in read ? read.value.get(id) : undefined
      if (!("value" in read)) {
        answers.set(id, { id, state: "failed", adAccountId })
      } else if (now === undefined) {
        answers.set(id, { id, state: "missing", adAccountId })
      } else {
        answers.set(id, {
          id,
          state: "found",
          adAccountId,
          configuredStatus: now,
          atTarget: now === target,
        })
      }
    }
  }
  return input.ids.map(
    (id) => answers.get(id) ?? { id, state: "failed", adAccountId: null },
  )
}
