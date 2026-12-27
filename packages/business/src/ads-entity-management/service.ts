import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import {
  type AdsStatusWriteHooks,
  type AdsStatusWriteRow,
  adsAdapterOf,
} from "../ads-analytics/network-adapter"
import { auditService } from "../audit/service"
import { logger } from "../logger"
import {
  type ActivationGuard,
  guardActivation,
  releaseActivation,
  settleActivation,
} from "./activation"
import { categoryOfStatus } from "./approval-classify"
import { approvalGate, type WriteOptions } from "./approval-gate"
import {
  hasUnresolvedIntent,
  intentRowOf,
  STATUS_PROCEDURE,
  type StatusRequestPayload,
  settledRowOf,
  statusOutputOf,
} from "./change-rows"
import { recordStatusInInventory } from "./inventory-record"
import { refreshAccountAfterWrite } from "./refresh-after-write"
import { notSupported } from "./refusal"
import {
  type EntityStatusCode,
  type GetEntityRecommendationsInput,
  type GetEntityRecommendationsOutput,
  getEntityRecommendationsInputSchema,
  type UpdateEntityStatusInput,
  type UpdateEntityStatusOutput,
  updateEntityStatusInputSchema,
  updateEntityStatusOutputSchema,
} from "./schema"
import { rejectedRow } from "./status-rows"
import { admitWriteCall, type WriteAdmission } from "./write-admission"
import {
  type AdsWriteActor,
  claimWriteRequest,
  findStoredWriteAnswer,
  fingerprintOf,
} from "./write-claim"

type WorkspaceInput<T> = T & { workspaceId: string }

/**
 * Who acts. A builder call names its member and is audited as `builder`; a
 * token call (public API, CLI, MCP) names its credential (`api-token:<id>`,
 * ...) and is attributed through the token middleware's audit context.
 */
export type AdsEntityActor = AdsWriteActor

const BUILDER_AUDIT_SOURCE = "builder"

const refusedRow = (
  id: string,
  code: EntityStatusCode,
  retryAfterSeconds?: number,
): AdsStatusWriteRow => rejectedRow(id, null, { code, retryAfterSeconds })

const describeRow = (
  input: WorkspaceInput<UpdateEntityStatusInput>,
  requestId: string | null,
  row: AdsStatusWriteRow,
): string =>
  JSON.stringify({
    requestId,
    network: input.network,
    level: input.level,
    id: row.id,
    adAccountId: row.adAccountId,
    requested: input.status,
    outcome: row.outcome,
    code: row.code ?? null,
    before: row.before,
    after: {
      configuredStatus: row.configuredStatus,
      effectiveStatus: row.effectiveStatus,
    },
  })

/** One audit entry per row; a row whose entry could not be queued is logged at error (a change to live ads with no trail). */
async function auditRows(
  input: WorkspaceInput<UpdateEntityStatusInput>,
  actor: AdsEntityActor,
  requestId: string | null,
  rows: readonly AdsStatusWriteRow[],
): Promise<void> {
  await Promise.all(
    rows.map(async (row) => {
      const queued = await auditService.record({
        action: "update",
        detail: `ads entity status: ${describeRow(input, requestId, row)}`,
        workspaceId: input.workspaceId,
        ...(actor.via === "builder"
          ? { userId: actor.userId, source: BUILDER_AUDIT_SOURCE }
          : {}),
      })
      if (!queued) {
        logger.error(
          {
            workspaceId: input.workspaceId,
            network: input.network,
            id: row.id,
            outcome: row.outcome,
          },
          "Ads status write: audit entry not queued",
        )
      }
    }),
  )
}

const toResults = (rows: readonly AdsStatusWriteRow[]) => ({
  results: rows.map(
    ({
      before: _before,
      observedAt: _observedAt,
      atTarget: _atTarget,
      ...result
    }) => result,
  ),
})

/** What a refused admission answers for every id: a limit is `throttled`, anything else (switch off, store down) `providerUnavailable`. */
const admissionRefusalRows = (
  ids: readonly string[],
  refusal: Extract<WriteAdmission, { admitted: false }>,
) =>
  ids.map((id) =>
    refusedRow(
      id,
      refusal.reason === "workspaceLimit" ? "throttled" : "providerUnavailable",
      refusal.retryAfterSeconds,
    ),
  )

/** The write's own history rows, as each account is prepared and settled; a failure to store one never changes what is sent or answered after the send. */
function historyHooks(input: {
  request: WorkspaceInput<UpdateEntityStatusInput>
  actor: AdsEntityActor
  requestId: string
}): AdsStatusWriteHooks {
  const { request, actor, requestId } = input
  const { workspaceId } = request
  return {
    prepared: async (prepared) => {
      try {
        // Stored only while the request is still ours (`sending`) and the workspace is not being purged: otherwise nothing is sent.
        return await adsChangeRepository.settleChanges({
          workspaceId,
          requestId,
          rows: prepared.map((row) => intentRowOf(request, row)),
          requireOpenRequest: true,
        })
      } catch (err) {
        logger.error(
          { err, workspaceId, requestId },
          "Ads status write: intent rows not stored; nothing is sent for them",
        )
        return false
      }
    },
    settled: async (rows) => {
      try {
        await adsChangeRepository.settleChanges({
          workspaceId,
          requestId,
          rows: rows.map((row) => settledRowOf(request, row)),
        })
      } catch (err) {
        logger.error(
          { err, workspaceId, requestId },
          "Ads status write: history rows not stored; the recovery job reads the objects back",
        )
      }
      await auditRows(request, actor, requestId, rows)
    },
  }
}

/** Stores the read-backs in the inventory, asks for one refresh per account touched, then answers the request from its rows. Nothing here changes the caller's answer. */
async function finishStatusRequest(input: {
  request: WorkspaceInput<UpdateEntityStatusInput>
  requestId: string
  rows: readonly AdsStatusWriteRow[]
}): Promise<void> {
  const { request, requestId, rows } = input
  const { workspaceId } = request
  await recordStatusInInventory({
    workspaceId,
    network: request.network,
    level: request.level,
    objects: rows.flatMap((row) =>
      row.adAccountId !== null &&
      row.configuredStatus !== null &&
      row.observedAt !== undefined
        ? [
            {
              adAccountKey: row.adAccountId,
              objectKey: row.id,
              configuredStatus: row.configuredStatus,
              effectiveStatus: row.effectiveStatus,
              observedAt: row.observedAt,
            },
          ]
        : [],
    ),
  })
  const touched = new Set(
    rows.flatMap((row) =>
      row.adAccountId !== null &&
      (row.outcome === "updated" || row.outcome === "unverified")
        ? [row.adAccountId]
        : [],
    ),
  )
  await Promise.all(
    [...touched].map((adAccountKey) =>
      refreshAccountAfterWrite({
        workspaceId,
        network: request.network,
        adAccountKey,
      }),
    ),
  )
  try {
    await adsChangeRepository.finishRequestFromRows({
      workspaceId,
      id: requestId,
      // An intent nobody stored the outcome of leaves the request open for the recovery job.
      canClose: (changes) => !hasUnresolvedIntent(changes),
      build: (changes) => statusOutputOf(request, changes),
    })
  } catch (err) {
    logger.error(
      { err, workspaceId, requestId },
      "Ads status write: request not closed; the recovery job closes it",
    )
  }
}

/**
 * `ads.updateEntityStatus` (public and builder): the network adapter's status
 * handler (Meta, Google and TikTok today), or every id refused with `notSupported`
 * where the network has none. One audit entry per object, with what was read
 * before and after, written as soon as its account is done; never a token or
 * a network answer.
 *
 * Every call that sends is a durable request (`AdsChangeRequest`) claimed
 * BEFORE anything is sent, with one history row per object (`AdsChange`: the
 * intent just before its send, the outcome after). A key the caller already
 * used answers with the stored answer (before write admission is asked: a
 * retry is not a new write), `idempotencyKeyReused` for another input and
 * `idempotencyKeyConflict` while the first call runs. A call past the write
 * admission (emergency switch, store down, the workspace's calls a minute)
 * sends and claims nothing.
 */
export async function updateAdsEntityStatus(
  raw: WorkspaceInput<UpdateEntityStatusInput>,
  actor: AdsEntityActor,
  options: WriteOptions = {},
): Promise<UpdateEntityStatusOutput> {
  const { workspaceId, ...rest } = raw
  const input = { ...updateEntityStatusInputSchema.parse(rest), workspaceId }
  const idempotencyKey = options.idempotencyKey ?? null
  const fingerprint = await fingerprintOf([
    STATUS_PROCEDURE,
    input.network,
    input.level,
    input.status,
    input.ids,
  ])
  const stored = await findStoredWriteAnswer({
    workspaceId,
    actor,
    procedure: STATUS_PROCEDURE,
    idempotencyKey,
    fingerprint,
  })
  if (stored) {
    return updateEntityStatusOutputSchema.parse(stored.result)
  }
  const approvalRefusal = await approvalGate({
    workspaceId,
    category: categoryOfStatus(input.status),
    approved: options.approved,
  })
  if (approvalRefusal) {
    return toResults(input.ids.map((id) => refusedRow(id, approvalRefusal)))
  }
  const admission = await admitWriteCall({ workspaceId })
  if (!admission.admitted) {
    return toResults(admissionRefusalRows(input.ids, admission))
  }
  const writer = adsAdapterOf(input.network)?.updateEntityStatus
  if (!writer) {
    const rows = input.ids.map((id) => refusedRow(id, "notSupported"))
    await auditRows(input, actor, null, rows)
    return toResults(rows)
  }
  // Turning on is a spend path: judged (and its money counted) before anything is claimed or sent.
  const guard =
    input.status === "active"
      ? await guardActivation({
          workspaceId,
          network: input.network,
          level: input.level,
          ids: input.ids,
          confirmSpend: input.confirmSpend === true,
        })
      : ({ kind: "proceed", counted: [] } satisfies ActivationGuard)
  if (guard.kind === "refused") {
    const rows = input.ids.map((id) =>
      refusedRow(id, guard.code, guard.retryAfterSeconds),
    )
    await auditRows(input, actor, null, rows)
    return toResults(rows)
  }
  const claim = await claimWriteRequest({
    workspaceId,
    actor,
    procedure: STATUS_PROCEDURE,
    idempotencyKey,
    fingerprint,
    payload: {
      network: input.network,
      level: input.level,
      ids: input.ids,
      status: input.status,
    } satisfies StatusRequestPayload,
  })
  if (claim.kind !== "claimed") {
    // Nothing is sent for this call: the money it counted goes back.
    await releaseActivation({ workspaceId, guard })
  }
  if (claim.kind === "unavailable") {
    return toResults(
      input.ids.map((id) => refusedRow(id, "providerUnavailable")),
    )
  }
  if (claim.kind === "replay") {
    return updateEntityStatusOutputSchema.parse(claim.result)
  }
  const rows = await writer(input, {
    ...historyHooks({ request: input, actor, requestId: claim.requestId }),
    countedBudgets: guard.budgets ?? [],
    watchedBudgetObjects: guard.watched ?? [],
  })
  await settleActivation({ workspaceId, guard, rows })
  await finishStatusRequest({
    request: input,
    requestId: claim.requestId,
    rows,
  })
  return toResults(rows)
}

/** `ads.getEntityRecommendations`: the network's own advice for the objects, where its adapter reads it. */
export async function getAdsEntityRecommendations(
  raw: WorkspaceInput<GetEntityRecommendationsInput>,
): Promise<GetEntityRecommendationsOutput> {
  const { workspaceId, ...rest } = raw
  const input = {
    ...getEntityRecommendationsInputSchema.parse(rest),
    workspaceId,
  }
  const reader = adsAdapterOf(input.network)?.readRecommendations
  if (!reader) {
    return {
      results: input.ids.map(notSupported),
    }
  }
  return { results: await reader(input) }
}
