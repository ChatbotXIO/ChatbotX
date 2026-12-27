import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import type { AdsEntityChangeRow } from "../ads-analytics/network-adapter"
import { adsAdapterOf } from "../ads-analytics/network-adapter"
import { logger } from "../logger"
import { checkRaise } from "./activation"
import { categoryOfChange } from "./approval-classify"
import {
  type ApprovedExecution,
  approvalGate,
  type WriteOptions,
} from "./approval-gate"
import { hasUnresolvedIntent } from "./change-rows"
import { evaluateChange } from "./entity-change-decision"
import {
  ENTITY_ROW_INDEX,
  type EntityChangePayload,
  entityChangeOutputOf,
  UPDATE_ENTITY_PROCEDURE,
} from "./entity-change-rows"
import {
  type EntityChangeCode,
  type EntityChangeField,
  type EntityChangeResult,
  type PreviewChangeInput,
  type PreviewChangeOutput,
  previewChangeInputSchema,
  publicFieldOf,
  requestedFieldOf,
  type UpdateEntityInput,
  type UpdateEntityOutput,
  updateEntityInputSchema,
  updateEntityOutputSchema,
} from "./entity-change-schema"
import { sendEntityRow } from "./entity-change-send"
import { recordFieldsInInventory } from "./inventory-record"
import {
  issuePreviewToken,
  PREVIEW_TOKEN_TTL_SECONDS,
  spendPreviewToken,
} from "./preview-token"
import { refreshAccountAfterWrite } from "./refresh-after-write"
import { getSpendGuardRails, guardSettingsOf } from "./spend-guard-rails-read"
import { admitWriteCall, type WriteAdmission } from "./write-admission"
import {
  type AdsWriteActor,
  claimWriteRequest,
  findStoredWriteAnswer,
  fingerprintOf,
} from "./write-claim"

type WorkspaceInput<T> = T & { workspaceId: string }

const refusalResult = (
  input: Pick<PreviewChangeInput, "id" | "change">,
  code: EntityChangeCode,
  retryAfterSeconds?: number,
): EntityChangeResult => ({
  id: input.id,
  field: requestedFieldOf(input.change),
  period: null,
  adAccountId: null,
  before: null,
  after: null,
  outcome: "rejected",
  code,
  ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
})

export const admissionCode = (
  refusal: Extract<WriteAdmission, { admitted: false }>,
): EntityChangeCode =>
  refusal.reason === "workspaceLimit" ? "throttled" : "providerUnavailable"

/** The token and the replay key bind the same parts of the input: what is changed, never how it was confirmed. */
export const inputPartsOf = (input: PreviewChangeInput) => [
  input.network,
  input.level,
  input.id,
  input.change,
]

const isMoneyChange = (input: PreviewChangeInput): boolean =>
  input.change.kind !== "rename"

export const toResult = (row: AdsEntityChangeRow): EntityChangeResult => {
  const {
    historyField: _historyField,
    observedAt: _observedAt,
    atTarget: _atTarget,
    inventory: _inventory,
    period,
    ...result
  } = row
  return { ...result, period: period ?? null }
}

/** What the apply call does with a preview token: a budget or spend cap change needs one that fits; a rename needs none. */
export async function spendTokenFor(
  input: WorkspaceInput<UpdateEntityInput>,
  actor: AdsWriteActor,
): Promise<
  | { status: "ok"; previewedField?: EntityChangeField }
  | { status: "previewRequired" | "unavailable" }
> {
  if (!isMoneyChange(input)) {
    return { status: "ok" }
  }
  if (!input.previewToken) {
    return { status: "previewRequired" }
  }
  try {
    const checked = await spendPreviewToken({
      token: input.previewToken,
      workspaceId: input.workspaceId,
      actor,
      procedure: UPDATE_ENTITY_PROCEDURE,
      inputParts: inputPartsOf(input),
    })
    return checked.valid
      ? {
          status: "ok",
          previewedField: checked.bound as EntityChangeField | undefined,
        }
      : { status: "previewRequired" }
  } catch (err) {
    logger.warn({ err }, "Ads entity change: preview token store unavailable")
    return { status: "unavailable" }
  }
}

/** The token step of an approved execution: the preview token was spent when the change was staged; what it decided comes back from there. */
const approvedTokenOf = (approved: ApprovedExecution) =>
  ({
    status: "ok",
    previewedField: (approved.previewBound ?? undefined) as
      | EntityChangeField
      | undefined,
  }) as const

/** Stores the read-back in the inventory, asks for a refresh of the account, closes the request from its row. Nothing here changes the answer. */
async function finishEntityRequest(input: {
  request: WorkspaceInput<UpdateEntityInput>
  payload: EntityChangePayload
  requestId: string
  row: AdsEntityChangeRow
}): Promise<void> {
  const { request, payload, requestId, row } = input
  const { workspaceId } = request
  if (row.adAccountId !== null && row.observedAt && row.inventory) {
    await recordFieldsInInventory({
      workspaceId,
      network: request.network,
      level: request.level,
      objects: [
        {
          adAccountKey: row.adAccountId,
          objectKey: row.id,
          observedAt: row.observedAt,
          fields: row.inventory,
        },
      ],
    })
  }
  if (
    row.adAccountId !== null &&
    (row.outcome === "updated" ||
      row.outcome === "accepted" ||
      row.outcome === "unverified")
  ) {
    await refreshAccountAfterWrite({
      workspaceId,
      network: request.network,
      adAccountKey: row.adAccountId,
    })
  }
  try {
    await adsChangeRepository.finishRequestFromRows({
      workspaceId,
      id: requestId,
      canClose: (changes) => !hasUnresolvedIntent(changes),
      build: (changes) => entityChangeOutputOf(payload, changes),
    })
  } catch (err) {
    logger.error(
      { err, workspaceId, requestId },
      "Ads entity change: request not closed; the recovery job closes it",
    )
  }
}

/**
 * `ads.updateEntity`: a rename, a budget or a spend cap of one Meta campaign,
 * ad set or ad. The same pipeline as `ads.updateEntityStatus`: a key already
 * used answers with the stored answer (before write admission), a call past the
 * admission claims and sends nothing, the durable request is claimed BEFORE
 * anything is sent, the intent row is stored just before the one send (decided
 * on a live read taken with the object's slot held), the outcome after.
 * A budget or spend cap needs the `previewToken` of `ads.previewChange` for the
 * exact input; the spend guard rails are judged again on the live read, so a
 * token never stands for a verdict. Where the workspace's approval policy covers
 * the change it is refused `approvalRequired` here (before admission and the
 * token), unless this is the execution of an approved staged change.
 */
export async function updateAdsEntity(
  raw: WorkspaceInput<UpdateEntityInput>,
  actor: AdsWriteActor,
  options: WriteOptions = {},
): Promise<UpdateEntityOutput> {
  const { workspaceId, ...rest } = raw
  const input = { ...updateEntityInputSchema.parse(rest), workspaceId }
  const idempotencyKey = options.idempotencyKey ?? null
  const payload: EntityChangePayload = {
    network: input.network,
    level: input.level,
    id: input.id,
    change: input.change,
  }
  const fingerprint = await fingerprintOf([
    UPDATE_ENTITY_PROCEDURE,
    ...inputPartsOf(input),
    input.expected ?? null,
  ])
  const stored = await findStoredWriteAnswer({
    workspaceId,
    actor,
    procedure: UPDATE_ENTITY_PROCEDURE,
    idempotencyKey,
    fingerprint,
  })
  if (stored) {
    return updateEntityOutputSchema.parse(stored.result)
  }
  const approvalRefusal = await approvalGate({
    workspaceId,
    category: categoryOfChange(input.change, input.expected),
    approved: options.approved,
  })
  if (approvalRefusal) {
    return { result: refusalResult(input, approvalRefusal) }
  }
  const admission = await admitWriteCall({ workspaceId })
  if (!admission.admitted) {
    return {
      result: refusalResult(
        input,
        admissionCode(admission),
        admission.retryAfterSeconds,
      ),
    }
  }
  const writer = adsAdapterOf(input.network)?.updateEntity
  if (!writer) {
    return { result: refusalResult(input, "notSupported") }
  }
  const token = options.approved
    ? approvedTokenOf(options.approved)
    : await spendTokenFor(input, actor)
  if (token.status !== "ok") {
    return {
      result: refusalResult(
        input,
        token.status === "unavailable"
          ? "providerUnavailable"
          : "previewRequired",
      ),
    }
  }
  const claim = await claimWriteRequest({
    workspaceId,
    actor,
    procedure: UPDATE_ENTITY_PROCEDURE,
    idempotencyKey,
    fingerprint,
    payload,
  })
  if (claim.kind === "unavailable") {
    return { result: refusalResult(input, "providerUnavailable") }
  }
  if (claim.kind === "replay") {
    return updateEntityOutputSchema.parse(claim.result)
  }
  const row = await sendEntityRow({
    workspaceId,
    actor,
    requestId: claim.requestId,
    rowIndex: ENTITY_ROW_INDEX,
    payload,
    expected: input.expected,
    confirmSpend: input.confirmSpend === true,
    previewedField: token.previewedField,
    settings: guardSettingsOf(await getSpendGuardRails(workspaceId)),
    writer,
  })
  await finishEntityRequest({
    request: input,
    payload,
    requestId: claim.requestId,
    row,
  })
  return { result: toResult(row) }
}

/**
 * `ads.previewChange`: reads the object live (admitted like a write call; a
 * dry run never calls a writing endpoint) and says what the change would do:
 * the value now, the target, the spend warnings, why it would be refused. A
 * change that can be applied gets a `previewToken` (10 minutes, once, bound to
 * the workspace, the actor and this exact input).
 */
export async function previewAdsEntityChange(
  raw: WorkspaceInput<PreviewChangeInput>,
  actor: AdsWriteActor,
): Promise<PreviewChangeOutput> {
  const { workspaceId, ...rest } = raw
  const input = { ...previewChangeInputSchema.parse(rest), workspaceId }
  const field = requestedFieldOf(input.change)
  const empty = {
    id: input.id,
    field,
    period: null,
    adAccountId: null,
    currency: null,
    current: null,
    target: null,
    minimumBudget: null,
    warnings: [],
    previewToken: null,
    expiresInSeconds: null,
  } satisfies Omit<PreviewChangeOutput, "refused">
  const refused = (code: EntityChangeCode, retryAfterSeconds?: number) => ({
    ...empty,
    refused: code,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  })
  const admission = await admitWriteCall({ workspaceId })
  if (!admission.admitted) {
    return refused(admissionCode(admission), admission.retryAfterSeconds)
  }
  const reader = adsAdapterOf(input.network)?.readEntityLive
  if (!reader) {
    return refused("notSupported")
  }
  const read = await reader({ workspaceId, level: input.level, id: input.id })
  if (read.state !== "ok") {
    return refused(read.code, read.retryAfterSeconds)
  }
  const { live } = read
  const evaluation = await evaluateChange(
    {
      workspaceId,
      network: input.network,
      level: input.level,
      id: input.id,
      change: input.change,
      settings: guardSettingsOf(await getSpendGuardRails(workspaceId)),
      checkRaise,
    },
    live,
  )
  const { decision, warnings } = evaluation
  const base = {
    ...empty,
    id: input.id,
    field: publicFieldOf(decision.field ?? field),
    period: live.budget?.period ?? null,
    adAccountId: live.adAccountId,
    currency: live.currency,
    current: decision.before,
    target: decision.kind === "send" ? decision.target : null,
    minimumBudget: live.minimumBudget,
    warnings,
  }
  if (decision.kind === "refuse") {
    return { ...base, refused: decision.code }
  }
  try {
    const previewToken = await issuePreviewToken({
      workspaceId,
      actor,
      procedure: UPDATE_ENTITY_PROCEDURE,
      inputParts: inputPartsOf(input),
      bound: decision.field,
    })
    return {
      ...base,
      refused: null,
      previewToken,
      expiresInSeconds: PREVIEW_TOKEN_TTL_SECONDS,
    }
  } catch (err) {
    logger.warn({ err }, "Ads entity change: preview token store unavailable")
    return { ...base, refused: "providerUnavailable" }
  }
}
