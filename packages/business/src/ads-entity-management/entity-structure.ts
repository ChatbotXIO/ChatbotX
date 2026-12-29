import { advertisingNetworks } from "@chatbotx.io/database/partials"
import { advertisingTreeRepository } from "@chatbotx.io/database/repositories"
import {
  type AdsChangeRowInput,
  adsChangeRepository,
} from "@chatbotx.io/database/repositories/ads-change"
import type { AdsChangeModel } from "@chatbotx.io/database/types"
import {
  type AdsEntityDeleteRow,
  type AdsEntityDuplicateRow,
  type AdsEntityStructureHooks,
  adsAdapterOf,
} from "../ads-analytics/network-adapter"
import { auditService } from "../audit/service"
import { logger } from "../logger"
import { approvalGate, type WriteOptions } from "./approval-gate"
import { hasUnresolvedIntent } from "./change-rows"
import { admissionCode } from "./entity-change"
import {
  type EntityChangeCode,
  entityChangeCodes,
} from "./entity-change-schema"
import {
  DELETE_FIELD,
  DUPLICATE_FIELD,
  deleteOutputOf,
  deleteSettledRowOf,
  duplicateOutputOf,
  duplicateSettledRowOf,
  isDeletedLive,
  structureIntentRowOf,
} from "./entity-structure-rows"
import {
  DELETE_ENTITY_PROCEDURE,
  type DeleteEntityInput,
  type DeleteEntityOutput,
  DUPLICATE_ENTITY_PROCEDURE,
  type DuplicateEntityCode,
  type DuplicateEntityInput,
  type DuplicateEntityOutput,
  deleteEntityInputSchema,
  deleteEntityOutputSchema,
  duplicateEntityInputSchema,
  duplicateEntityOutputSchema,
  META_SYNC_DEEP_COPY_MAX_ADS,
  type PreviewDeleteInput,
  type PreviewDeleteOutput,
  previewDeleteInputSchema,
} from "./entity-structure-schema"
import { recordFieldsInInventory } from "./inventory-record"
import {
  issuePreviewToken,
  PREVIEW_TOKEN_TTL_SECONDS,
  spendPreviewToken,
} from "./preview-token"
import { refreshAccountAfterWrite } from "./refresh-after-write"
import { admitWriteCall } from "./write-admission"
import {
  type AdsWriteActor,
  claimWriteRequest,
  findStoredWriteAnswer,
  fingerprintOf,
} from "./write-claim"

type WorkspaceInput<T> = T & { workspaceId: string }
type StructureTarget = Pick<DeleteEntityInput, "network" | "level" | "id">

const BUILDER_AUDIT_SOURCE = "builder"

const targetPartsOf = (input: StructureTarget) => [
  input.network,
  input.level,
  input.id,
]

/** One audit entry per call; one that could not be queued is logged at error (a change to live ads with no trail). */
async function audit(input: {
  workspaceId: string
  actor: AdsWriteActor
  action: string
  detail: Record<string, unknown>
}): Promise<void> {
  const queued = await auditService.record({
    action: input.action,
    detail: `ads entity ${input.action}: ${JSON.stringify(input.detail)}`,
    workspaceId: input.workspaceId,
    ...(input.actor.via === "builder"
      ? { userId: input.actor.userId, source: BUILDER_AUDIT_SOURCE }
      : {}),
  })
  if (!queued) {
    logger.error(
      { workspaceId: input.workspaceId, ...input.detail },
      "Ads entity structure change: audit entry not queued",
    )
  }
}

/** What differs between a delete and a duplicate; the pipeline around it is one. */
type StructureOperation<Row, Output extends Record<string, unknown>> = {
  procedure: string
  field: string
  workspaceId: string
  actor: AdsWriteActor
  idempotencyKey: string | null
  payload: StructureTarget & { deepCopy?: boolean }
  fingerprint: string
  refusal: (code: DuplicateEntityCode, retryAfterSeconds?: number) => Output
  parseOutput: (stored: Record<string, unknown>) => Output
  /** The canonical answer, built from the request's rows (live call, recovery job and replay agree). */
  outputOfRows: (changes: AdsChangeModel[]) => Output
  /** The answer of this call, from the row the writer returned. */
  toOutput: (row: Row) => Output
  /** The adapter's writer of the network; undefined where it has none. */
  write:
    | ((prepared: AdsEntityStructureHooks["prepared"]) => Promise<Row>)
    | undefined
  settledRowOf: (row: Row) => AdsChangeRowInput
  adAccountOf: (row: Row) => string | null
  /** Stores what the answer read in the inventory and asks for a refresh; nothing here changes the answer. */
  afterWrite: (row: Row) => Promise<void>
  auditOf: (row: Row) => Record<string, unknown>
  /** A check after write admission and before the claim (the delete's preview token); a code refuses the call. */
  beforeClaim?: () => Promise<DuplicateEntityCode | null>
  /** A check before write admission (the approval gate); a code refuses the call. */
  beforeAdmission?: () => Promise<DuplicateEntityCode | null>
}

/**
 * The pipeline of `ads.updateEntity`, for the calls that delete or copy an
 * object: a key already used answers with the stored answer (before write
 * admission), the durable request is claimed BEFORE anything is sent, the
 * intent row is stored just before the one send, the outcome after, and the
 * answer is built from the rows. Nothing is ever retried.
 */
async function runStructureOperation<
  Row,
  Output extends Record<string, unknown>,
>(operation: StructureOperation<Row, Output>): Promise<Output> {
  const { workspaceId, actor, procedure, idempotencyKey, fingerprint } =
    operation
  const stored = await findStoredWriteAnswer({
    workspaceId,
    actor,
    procedure,
    idempotencyKey,
    fingerprint,
  })
  if (stored) {
    return operation.parseOutput(stored.result)
  }
  const gateRefusal = await operation.beforeAdmission?.()
  if (gateRefusal) {
    return operation.refusal(gateRefusal)
  }
  const admission = await admitWriteCall({ workspaceId })
  if (!admission.admitted) {
    return operation.refusal(
      admissionCode(admission),
      admission.retryAfterSeconds,
    )
  }
  if (!operation.write) {
    return operation.refusal("notSupported")
  }
  const refusal = await operation.beforeClaim?.()
  if (refusal) {
    return operation.refusal(refusal)
  }
  const claim = await claimWriteRequest({
    workspaceId,
    actor,
    procedure,
    idempotencyKey,
    fingerprint,
    payload: operation.payload,
  })
  if (claim.kind === "unavailable") {
    return operation.refusal("providerUnavailable")
  }
  if (claim.kind === "replay") {
    return operation.parseOutput(claim.result)
  }
  const row = await operation.write(
    async ({ adAccountId, vendorRequestId }) => {
      try {
        return await adsChangeRepository.settleChanges({
          workspaceId,
          requestId: claim.requestId,
          rows: [
            structureIntentRowOf(
              operation.payload,
              operation.field,
              adAccountId,
              vendorRequestId,
            ),
          ],
          requireOpenRequest: true,
        })
      } catch (err) {
        logger.error(
          { err, workspaceId, requestId: claim.requestId },
          "Ads entity structure change: intent row not stored; nothing is sent",
        )
        return false
      }
    },
  )
  try {
    await adsChangeRepository.settleChanges({
      workspaceId,
      requestId: claim.requestId,
      rows: [operation.settledRowOf(row)],
    })
  } catch (err) {
    logger.error(
      { err, workspaceId, requestId: claim.requestId },
      "Ads entity structure change: history row not stored; the recovery job closes the request",
    )
  }
  await audit({
    workspaceId,
    actor,
    action: operation.field,
    detail: {
      requestId: claim.requestId,
      network: operation.payload.network,
      level: operation.payload.level,
      id: operation.payload.id,
      adAccountId: operation.adAccountOf(row),
      ...operation.auditOf(row),
    },
  })
  await operation.afterWrite(row)
  try {
    await adsChangeRepository.finishRequestFromRows({
      workspaceId,
      id: claim.requestId,
      canClose: (changes) => !hasUnresolvedIntent(changes),
      build: (changes) => operation.outputOfRows(changes),
    })
  } catch (err) {
    logger.error(
      { err, workspaceId, requestId: claim.requestId },
      "Ads entity structure change: request not closed; the recovery job closes it",
    )
  }
  return operation.toOutput(row)
}

/** What the object has under it in our copy (null for an ad: it has none). */
async function childCountsOf(input: {
  workspaceId: string
  network: StructureTarget["network"]
  adAccountId: string
  level: StructureTarget["level"]
  id: string
}): Promise<{ adSets: number; ads: number }> {
  const network = advertisingNetworks.safeParse(input.network)
  if (!network.success) {
    return { adSets: 0, ads: 0 }
  }
  return await advertisingTreeRepository.countChildrenOfObject({
    workspaceId: input.workspaceId,
    network: network.data,
    accountKey: input.adAccountId,
    level: input.level,
    key: input.id,
  })
}

const deleteCodeOf = (code: DuplicateEntityCode): EntityChangeCode => {
  const parsed = entityChangeCodes.safeParse(code)
  return parsed.success ? parsed.data : "providerRejected"
}

const deleteRefusal = (
  id: string,
  code: DuplicateEntityCode,
  retryAfterSeconds?: number,
): DeleteEntityOutput => ({
  result: {
    id,
    outcome: "rejected",
    adAccountId: null,
    // A delete never answers with a code only a copy has.
    code: deleteCodeOf(code),
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  },
})

/**
 * `ads.previewDeleteEntity`: reads the object live (admitted like a write call;
 * nothing is sent), says its name and what the delete takes with it, and issues
 * the `previewToken` the delete needs (10 minutes, one use, bound to the
 * workspace, the actor and this object).
 */
export async function previewDeleteAdsEntity(
  raw: WorkspaceInput<PreviewDeleteInput>,
  actor: AdsWriteActor,
): Promise<PreviewDeleteOutput> {
  const { workspaceId, ...rest } = raw
  const input = { ...previewDeleteInputSchema.parse(rest), workspaceId }
  const refused = (
    code: PreviewDeleteOutput["refused"],
    retryAfterSeconds?: number,
  ): PreviewDeleteOutput => ({
    id: input.id,
    adAccountId: null,
    name: null,
    childCounts: null,
    refused: code,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    previewToken: null,
    expiresInSeconds: null,
  })
  const admission = await admitWriteCall({ workspaceId })
  if (!admission.admitted) {
    return refused(admissionCode(admission), admission.retryAfterSeconds)
  }
  const reader = adsAdapterOf(input.network)?.readEntityLive
  if (!(adsAdapterOf(input.network)?.deleteEntity && reader)) {
    return refused("notSupported")
  }
  const read = await reader({ workspaceId, level: input.level, id: input.id })
  if (read.state !== "ok") {
    return refused(read.code, read.retryAfterSeconds)
  }
  const { live } = read
  if (isDeletedLive(live)) {
    return refused("notFound")
  }
  const base = {
    id: input.id,
    adAccountId: live.adAccountId,
    name: live.name,
    childCounts:
      input.level === "ad"
        ? null
        : await childCountsOf({
            workspaceId,
            network: input.network,
            adAccountId: live.adAccountId,
            level: input.level,
            id: input.id,
          }),
  }
  try {
    const previewToken = await issuePreviewToken({
      workspaceId,
      actor,
      procedure: DELETE_ENTITY_PROCEDURE,
      inputParts: targetPartsOf(input),
    })
    return {
      ...base,
      refused: null,
      previewToken,
      expiresInSeconds: PREVIEW_TOKEN_TTL_SECONDS,
    }
  } catch (err) {
    logger.warn({ err }, "Ads entity delete: preview token store unavailable")
    return {
      ...base,
      refused: "providerUnavailable",
      previewToken: null,
      expiresInSeconds: null,
    }
  }
}

/** Spends the preview token of a delete (`ads.previewDeleteEntity`): the code that refuses the call, or null when the token fits this object. */
export async function spendDeleteToken(
  input: WorkspaceInput<DeleteEntityInput>,
  actor: AdsWriteActor,
): Promise<"previewRequired" | "providerUnavailable" | null> {
  if (!input.previewToken) {
    return "previewRequired"
  }
  try {
    const checked = await spendPreviewToken({
      token: input.previewToken,
      workspaceId: input.workspaceId,
      actor,
      procedure: DELETE_ENTITY_PROCEDURE,
      inputParts: targetPartsOf(input),
    })
    return checked.valid ? null : "previewRequired"
  } catch (err) {
    logger.warn({ err }, "Ads entity delete: preview token store unavailable")
    return "providerUnavailable"
  }
}

/**
 * `ads.deleteEntity`: deletes one Meta campaign, ad set or ad (final: there is
 * no restore). It needs the `previewToken` of `ads.previewDeleteEntity` for
 * this very object (missing, used, expired or for another object: nothing is
 * sent, `previewRequired`). The row becomes `deleted` only from the network's
 * own confirmation; a send whose answer was lost is read back and never sent
 * again. Who may call it (a superAdmin member, an `adsAdmin` token) is decided
 * by the caller's gate, not here.
 */
export async function deleteAdsEntity(
  raw: WorkspaceInput<DeleteEntityInput>,
  actor: AdsWriteActor,
  options: WriteOptions = {},
): Promise<DeleteEntityOutput> {
  const { workspaceId, ...rest } = raw
  const input = { ...deleteEntityInputSchema.parse(rest), workspaceId }
  const payload = {
    network: input.network,
    level: input.level,
    id: input.id,
  } satisfies StructureTarget
  return await runStructureOperation<AdsEntityDeleteRow, DeleteEntityOutput>({
    procedure: DELETE_ENTITY_PROCEDURE,
    field: DELETE_FIELD,
    workspaceId,
    actor,
    idempotencyKey: options.idempotencyKey ?? null,
    payload,
    fingerprint: await fingerprintOf([
      DELETE_ENTITY_PROCEDURE,
      ...targetPartsOf(input),
    ]),
    refusal: (code, retryAfterSeconds) =>
      deleteRefusal(input.id, code, retryAfterSeconds),
    parseOutput: (stored) => deleteEntityOutputSchema.parse(stored),
    outputOfRows: (changes) => deleteOutputOf(payload, changes),
    toOutput: ({ id, outcome, adAccountId, code, retryAfterSeconds }) => ({
      result: {
        id,
        outcome,
        adAccountId,
        ...(code === undefined ? {} : { code }),
        ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      },
    }),
    write: (() => {
      const deleter = adsAdapterOf(input.network)?.deleteEntity
      return deleter
        ? (prepared) =>
            deleter(
              { workspaceId, level: input.level, id: input.id },
              { prepared },
            )
        : undefined
    })(),
    settledRowOf: (row) => deleteSettledRowOf(payload, row),
    adAccountOf: (row) => row.adAccountId,
    afterWrite: async (row) => {
      if (row.adAccountId === null) {
        return
      }
      if (row.observedAt && row.inventory) {
        await recordFieldsInInventory({
          workspaceId,
          network: input.network,
          level: input.level,
          objects: [
            {
              adAccountKey: row.adAccountId,
              objectKey: input.id,
              observedAt: row.observedAt,
              fields: row.inventory,
            },
          ],
        })
      }
      if (row.outcome !== "rejected") {
        await refreshAccountAfterWrite({
          workspaceId,
          network: input.network,
          adAccountKey: row.adAccountId,
        })
      }
    },
    auditOf: (row) => ({
      name: row.name,
      outcome: row.outcome,
      code: row.code ?? null,
    }),
    beforeAdmission: async () =>
      await approvalGate({
        workspaceId,
        category: "delete",
        approved: options.approved,
      }),
    // An approved execution spent its preview token when it was staged.
    beforeClaim: async () =>
      options.approved ? null : await spendDeleteToken(input, actor),
  })
}

/**
 * `ads.duplicateEntity`: copies one Meta campaign, ad set or ad, always
 * PAUSED (so a copy never starts spending and needs no spend guard). A
 * create-type call: it is sent once and never retried, and a send whose answer
 * was lost stays `unverified` (check Ads Manager for a copy). `deepCopy` also
 * copies the children, only while the object has at most
 * `META_SYNC_DEEP_COPY_MAX_ADS` ads (Meta's synchronous limit).
 */
export async function duplicateAdsEntity(
  raw: WorkspaceInput<DuplicateEntityInput>,
  actor: AdsWriteActor,
  options: { idempotencyKey?: string | null } = {},
): Promise<DuplicateEntityOutput> {
  const { workspaceId, ...rest } = raw
  const input = { ...duplicateEntityInputSchema.parse(rest), workspaceId }
  const deepCopy = input.deepCopy === true
  const payload = {
    network: input.network,
    level: input.level,
    id: input.id,
    deepCopy,
  }
  return await runStructureOperation<
    AdsEntityDuplicateRow,
    DuplicateEntityOutput
  >({
    procedure: DUPLICATE_ENTITY_PROCEDURE,
    field: DUPLICATE_FIELD,
    workspaceId,
    actor,
    idempotencyKey: options.idempotencyKey ?? null,
    payload,
    fingerprint: await fingerprintOf([
      DUPLICATE_ENTITY_PROCEDURE,
      ...targetPartsOf(input),
      deepCopy,
    ]),
    refusal: (code, retryAfterSeconds) => ({
      result: {
        id: input.id,
        outcome: "rejected",
        adAccountId: null,
        copyId: null,
        code,
        ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      },
    }),
    parseOutput: (stored) => duplicateEntityOutputSchema.parse(stored),
    outputOfRows: (changes) => duplicateOutputOf(payload, changes),
    toOutput: ({ vendorRequestId: _vendorRequestId, ...result }) => ({
      result,
    }),
    write: (() => {
      const duplicator = adsAdapterOf(input.network)?.duplicateEntity
      return duplicator
        ? (prepared) =>
            duplicator(
              { workspaceId, level: input.level, id: input.id, deepCopy },
              {
                prepared,
                decide: async ({ adAccountId }) => {
                  if (!deepCopy) {
                    return null
                  }
                  const counts = await childCountsOf({
                    workspaceId,
                    network: input.network,
                    adAccountId,
                    level: input.level,
                    id: input.id,
                  })
                  return counts.ads > META_SYNC_DEEP_COPY_MAX_ADS
                    ? "deepCopyTooLarge"
                    : null
                },
              },
            )
        : undefined
    })(),
    settledRowOf: (row) => duplicateSettledRowOf(payload, row),
    adAccountOf: (row) => row.adAccountId,
    afterWrite: async (row) => {
      if (row.adAccountId !== null && row.outcome !== "rejected") {
        await refreshAccountAfterWrite({
          workspaceId,
          network: input.network,
          adAccountKey: row.adAccountId,
        })
      }
    },
    auditOf: (row) => ({
      deepCopy,
      outcome: row.outcome,
      copyId: row.copyId,
      code: row.code ?? null,
    }),
  })
}
