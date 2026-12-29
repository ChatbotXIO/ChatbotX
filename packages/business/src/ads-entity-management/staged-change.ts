import {
  ADS_STAGED_CHANGE_TTL_DAYS,
  type AdsApprovalCategory,
  advertisingNetworks,
} from "@chatbotx.io/database/partials"
import { advertisingInventoryRepository } from "@chatbotx.io/database/repositories"
import { adsStagedChangeRepository } from "@chatbotx.io/database/repositories/ads-staged-change"
import type { AdsStagedChangeModel } from "@chatbotx.io/database/types"
import { adsLevels } from "../ads-analytics/ad-performance-report-schema"
import { auditService } from "../audit/service"
import { logger } from "../logger"
import {
  categoryOfBulk,
  categoryOfChange,
  categoryOfStatus,
} from "./approval-classify"
import { getApprovalCategories } from "./approval-gate"
import type {
  ListStagedChangesInput,
  ListStagedChangesOutput,
  StageChangeInput,
  StageChangeOutput,
  StagedChange,
  StagedOperation,
} from "./approval-schema"
import { STATUS_PROCEDURE } from "./change-rows"
import { bulkInputPartsOf } from "./entity-bulk-preview"
import { BULK_UPDATE_PROCEDURE } from "./entity-bulk-schema"
import { spendTokenFor } from "./entity-change"
import { UPDATE_ENTITY_PROCEDURE } from "./entity-change-rows"
import { spendDeleteToken } from "./entity-structure"
import { DELETE_ENTITY_PROCEDURE } from "./entity-structure-schema"
import { spendPreviewToken } from "./preview-token"
import {
  isProposer,
  isSecondPerson,
  personOf,
  stagedActorOf,
} from "./staged-change-actor"
import {
  type AdsWriteActor,
  actorHasPerson,
  fingerprintOf,
} from "./write-claim"

const DAY_MS = 24 * 60 * 60 * 1000
const BUILDER_AUDIT_SOURCE = "builder"

/**
 * What the caller may do, from the route's own gate: a delete is the admin's (a
 * superAdmin member, an `adsAdmin` token with full access), money changes need
 * the `ads` permission to write (a member's `ads`, a full-access token with the
 * `ads` scope). A read-only viewer holds neither.
 */
export type ApprovalCaller = { canAdmin: boolean; canWriteAds: boolean }

const OPERATION_OF_PROCEDURE: Record<string, StagedOperation> = {
  [UPDATE_ENTITY_PROCEDURE]: "updateEntity",
  [BULK_UPDATE_PROCEDURE]: "bulkUpdateEntities",
  [STATUS_PROCEDURE]: "updateEntityStatus",
  [DELETE_ENTITY_PROCEDURE]: "deleteEntity",
}

/** What a staged change stores of a call: the procedure it stands for, its category and the input without anything single-use or the caller's own confirmation. */
type StagedCall = {
  procedure: string
  category: AdsApprovalCategory | null
  network: string
  level: string
  payload: Record<string, unknown>
}

function callOf(input: StageChangeInput): StagedCall {
  switch (input.operation) {
    case "updateEntity": {
      const { network, level, id, change, expected } = input.input
      return {
        procedure: UPDATE_ENTITY_PROCEDURE,
        category: categoryOfChange(change, expected),
        network,
        level,
        payload: { network, level, id, change, expected },
      }
    }
    case "bulkUpdateEntities": {
      const { network, level, rows } = input.input
      return {
        procedure: BULK_UPDATE_PROCEDURE,
        category: categoryOfBulk(rows),
        network,
        level,
        payload: { network, level, rows },
      }
    }
    case "updateEntityStatus": {
      const { network, level, ids, status } = input.input
      return {
        procedure: STATUS_PROCEDURE,
        category: categoryOfStatus(status),
        network,
        level,
        payload: { network, level, ids, status },
      }
    }
    case "deleteEntity": {
      const { network, level, id } = input.input
      return {
        procedure: DELETE_ENTITY_PROCEDURE,
        category: "delete",
        network,
        level,
        payload: { network, level, id },
      }
    }
    default:
      return input satisfies never
  }
}

/** Spends the preview token exactly as the direct call would; what the token decided comes back as `bound`. */
async function spendStagingToken(
  workspaceId: string,
  input: StageChangeInput,
  actor: AdsWriteActor,
): Promise<
  | { refused: null; bound: string | null }
  | { refused: "previewRequired" | "providerUnavailable" }
> {
  switch (input.operation) {
    case "updateEntity": {
      const token = await spendTokenFor({ ...input.input, workspaceId }, actor)
      return token.status === "ok"
        ? { refused: null, bound: token.previewedField ?? null }
        : {
            refused:
              token.status === "unavailable"
                ? "providerUnavailable"
                : "previewRequired",
          }
    }
    case "bulkUpdateEntities": {
      const { network, level, rows, previewToken } = input.input
      try {
        const checked = await spendPreviewToken({
          token: previewToken,
          workspaceId,
          actor,
          procedure: BULK_UPDATE_PROCEDURE,
          inputParts: bulkInputPartsOf(network, level, rows),
        })
        return checked.valid
          ? { refused: null, bound: checked.bound ?? null }
          : { refused: "previewRequired" }
      } catch (err) {
        logger.warn(
          { err },
          "Ads staged change: preview token store unavailable",
        )
        return { refused: "providerUnavailable" }
      }
    }
    case "updateEntityStatus":
      return { refused: null, bound: null }
    case "deleteEntity": {
      const refused = await spendDeleteToken(
        { ...input.input, workspaceId },
        actor,
      )
      return refused ? { refused } : { refused: null, bound: null }
    }
    default:
      return input satisfies never
  }
}

const refusedStage = (refused: NonNullable<StageChangeOutput["refused"]>) =>
  ({
    id: null,
    state: null,
    expiresAt: null,
    isAlreadyWaiting: false,
    refused,
  }) satisfies StageChangeOutput

const stagedOutput = (row: AdsStagedChangeModel, isAlreadyWaiting: boolean) =>
  ({
    id: row.id,
    state: row.state,
    expiresAt: row.expiresAt.toISOString(),
    isAlreadyWaiting,
    refused: null,
  }) satisfies StageChangeOutput

/** An entry of the audit trail for a staging or a decision; one that cannot be queued is logged. */
export async function auditApproval(input: {
  workspaceId: string
  actor: AdsWriteActor
  action: "staged" | "approved" | "rejected"
  detail: Record<string, unknown>
}): Promise<void> {
  const queued = await auditService.record({
    action: "update",
    detail: `ads staged change ${input.action}: ${JSON.stringify(input.detail)}`,
    workspaceId: input.workspaceId,
    ...(input.actor.via === "builder"
      ? { userId: input.actor.userId, source: BUILDER_AUDIT_SOURCE }
      : {}),
  })
  if (!queued) {
    logger.error(
      { workspaceId: input.workspaceId, action: input.action },
      "Ads staged change: audit entry not queued",
    )
  }
}

/**
 * `ads.stageChange`: keeps a change a covered operation refused with
 * `approvalRequired`, for a different person to approve. The caller needs the
 * permission the direct call needs (checked by the route; a delete's admin
 * flag here), the policy must cover this exact change now, and its preview
 * token is spent here as the direct call would spend it (the approver's
 * execution does not need one). Nothing is sent to a network and no write
 * request is claimed; the same payload while one waits is one staged change.
 */
export async function stageAdsChange(
  raw: StageChangeInput & { workspaceId: string },
  actor: AdsWriteActor,
  caller: ApprovalCaller,
): Promise<StageChangeOutput> {
  const { workspaceId, ...input } = raw
  const call = callOf(input as StageChangeInput)
  // A second person is proven only when the proposer is one person too: a
  // plain workspace token (anyone holding it) cannot stage, or its holder could
  // approve the change as a member.
  if (
    (call.category && !holdsPermissionFor(call.category, caller)) ||
    !actorHasPerson(actor)
  ) {
    return refusedStage("permissionMissing")
  }
  let categories: AdsApprovalCategory[]
  try {
    categories = await getApprovalCategories(workspaceId)
  } catch (err) {
    logger.error({ err, workspaceId }, "Ads approval policy unreadable")
    return refusedStage("providerUnavailable")
  }
  if (call.category === null || !categories.includes(call.category)) {
    return refusedStage("approvalNotRequired")
  }
  const fingerprint = await fingerprintOf([call.procedure, call.payload])
  const waiting = await adsStagedChangeRepository.findOpenByFingerprint({
    workspaceId,
    fingerprint,
  })
  if (waiting) {
    return stagedOutput(waiting, true)
  }
  const token = await spendStagingToken(
    workspaceId,
    input as StageChangeInput,
    actor,
  )
  if (token.refused) {
    return refusedStage(token.refused)
  }
  const proposer = stagedActorOf(actor)
  const stored = await adsStagedChangeRepository.stage({
    workspaceId,
    procedure: call.procedure,
    category: call.category,
    network: call.network,
    level: call.level,
    payload: call.payload,
    previewBound: token.bound,
    fingerprint,
    proposer: { ...proposer, personId: personOf(actor) },
    expiresAt: new Date(Date.now() + ADS_STAGED_CHANGE_TTL_DAYS * DAY_MS),
  })
  if (stored.kind !== "staged") {
    return refusedStage("providerUnavailable")
  }
  if (stored.isNew) {
    await auditApproval({
      workspaceId,
      actor,
      action: "staged",
      detail: {
        id: stored.row.id,
        procedure: call.procedure,
        category: call.category,
        network: call.network,
        level: call.level,
      },
    })
  }
  return stagedOutput(stored.row, !stored.isNew)
}

/** Whether the caller holds the permission this change needs now (money: `ads` to write; delete: the admin). */
export const holdsPermissionFor = (
  category: AdsApprovalCategory,
  caller: ApprovalCaller,
): boolean => (category === "delete" ? caller.canAdmin : caller.canWriteAds)

/** The ids a staged change touches, as its stored input names them: `id` (one object), `ids` (a turn-on) or the bulk `rows`. */
function stagedObjectKeys(payload: Record<string, unknown>): string[] {
  const { id, ids, rows } = payload
  if (Array.isArray(rows)) {
    return rows.map((row: { id?: unknown }) => String(row.id))
  }
  if (Array.isArray(ids)) {
    return ids.map(String)
  }
  return id === undefined ? [] : [String(id)]
}

type ObjectLabels = Awaited<
  ReturnType<typeof advertisingInventoryRepository.findObjectLabels>
>

const labelKey = (row: AdsStagedChangeModel, key: string) =>
  `${row.network}:${row.level}:${key}`

function stagedChangeOf(
  row: AdsStagedChangeModel,
  viewer: { actor: AdsWriteActor; caller: ApprovalCaller },
  now: Date,
  labels: ObjectLabels,
): StagedChange {
  const proposedByYou = isProposer(row, viewer.actor)
  return {
    id: row.id,
    operation: OPERATION_OF_PROCEDURE[row.procedure] ?? "updateEntity",
    category: row.category,
    network: row.network,
    level: row.level,
    input: row.payload,
    objects: stagedObjectKeys(row.payload).map((key) => {
      const label = labels.get(labelKey(row, key))
      return {
        id: key,
        name: label?.name ?? null,
        currency: label?.currency ?? null,
      }
    }),
    state: row.state,
    proposedByYou,
    canDecide:
      row.state === "pending" &&
      row.expiresAt > now &&
      isSecondPerson(row, viewer.actor) &&
      holdsPermissionFor(row.category, viewer.caller),
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    resultCode: row.resultCode,
    result: row.result,
    resultRequestId: row.resultRequestId,
  }
}

/** `ads.listStagedChanges`: newest first, by keyset on the id. */
export async function listAdsStagedChanges(
  raw: ListStagedChangesInput & { workspaceId: string },
  viewer: { actor: AdsWriteActor; caller: ApprovalCaller },
): Promise<ListStagedChangesOutput> {
  const { workspaceId, limit } = raw
  const rows = await adsStagedChangeRepository.list({
    workspaceId,
    states: raw.state,
    proposer: raw.mine ? stagedActorOf(viewer.actor) : undefined,
    id: raw.id,
    beforeId: raw.cursor,
    limit: limit + 1,
  })
  const page = rows.slice(0, limit)
  const now = new Date()
  const labels = await advertisingInventoryRepository.findObjectLabels({
    workspaceId,
    objects: page.flatMap((row) => {
      const network = advertisingNetworks.safeParse(row.network)
      const level = adsLevels.safeParse(row.level)
      return network.success && level.success
        ? stagedObjectKeys(row.payload).map((key) => ({
            network: network.data,
            level: level.data,
            key,
          }))
        : []
    }),
  })
  return {
    items: page.map((row) => stagedChangeOf(row, viewer, now, labels)),
    nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
  }
}
