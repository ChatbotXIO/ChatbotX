import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import { adsStagedChangeRepository } from "@chatbotx.io/database/repositories/ads-staged-change"
import type { AdsStagedChangeModel } from "@chatbotx.io/database/types"
import { approvedExecutionOf } from "./approval-gate"
import type {
  DecideStagedChangeInput,
  DecideStagedChangeOutput,
} from "./approval-schema"
import { STATUS_PROCEDURE } from "./change-rows"
import { updateAdsBulkEntities } from "./entity-bulk"
import {
  BULK_UPDATE_PROCEDURE,
  bulkUpdateEntitiesInputSchema,
} from "./entity-bulk-schema"
import { updateAdsEntity } from "./entity-change"
import { UPDATE_ENTITY_PROCEDURE } from "./entity-change-rows"
import { updateEntityInputSchema } from "./entity-change-schema"
import { deleteAdsEntity } from "./entity-structure"
import {
  DELETE_ENTITY_PROCEDURE,
  deleteEntityInputSchema,
} from "./entity-structure-schema"
import { updateEntityStatusInputSchema } from "./schema"
import { updateAdsEntityStatus } from "./service"
import {
  type ApprovalCaller,
  auditApproval,
  holdsPermissionFor,
} from "./staged-change"
import {
  approvalKeyOf,
  isSecondPerson,
  stagedActorOf,
} from "./staged-change-actor"
import { settleAfterWrite } from "./staged-change-settle"
import { type AdsWriteActor, actorHasPerson, actorScopeOf } from "./write-claim"

/**
 * Runs the write a staged change stands for through the normal pipeline (write
 * admission, live read, the stale check against the `expected` the proposer
 * saw, the spend guard rails and 24-hour ledger again, the claim before the
 * send), as the approver. Only the gate and the preview token are lifted
 * (`approved`): the token was spent when it was staged.
 */
async function executeStaged(
  row: AdsStagedChangeModel,
  actor: AdsWriteActor,
  confirmSpend: boolean,
): Promise<Record<string, unknown>> {
  const { workspaceId } = row
  const options = {
    idempotencyKey: approvalKeyOf(row),
    approved: approvedExecutionOf(row.previewBound),
  }
  switch (row.procedure) {
    case UPDATE_ENTITY_PROCEDURE:
      return await updateAdsEntity(
        {
          ...updateEntityInputSchema.parse({ ...row.payload, confirmSpend }),
          workspaceId,
        },
        actor,
        options,
      )
    case BULK_UPDATE_PROCEDURE:
      return await updateAdsBulkEntities(
        {
          // The preview token was spent at staging: the approved execution never reads this one.
          ...bulkUpdateEntitiesInputSchema.parse({
            ...row.payload,
            previewToken: "",
            confirmSpend,
          }),
          workspaceId,
        },
        actor,
        options,
      )
    case STATUS_PROCEDURE:
      return await updateAdsEntityStatus(
        {
          ...updateEntityStatusInputSchema.parse({
            ...row.payload,
            confirmSpend,
          }),
          workspaceId,
        },
        actor,
        options,
      )
    case DELETE_ENTITY_PROCEDURE:
      return await deleteAdsEntity(
        { ...deleteEntityInputSchema.parse(row.payload), workspaceId },
        actor,
        options,
      )
    default:
      throw new Error(`Unknown staged procedure ${row.procedure}`)
  }
}

const refused = (
  id: string,
  code: NonNullable<DecideStagedChangeOutput["refused"]>,
): DecideStagedChangeOutput => ({
  id,
  state: null,
  result: null,
  resultCode: null,
  refused: code,
})

const outputOf = (row: AdsStagedChangeModel): DecideStagedChangeOutput => ({
  id: row.id,
  state: row.state,
  result: row.result,
  resultCode: row.resultCode,
  refused: null,
})

/** How long an approval's first call is given before a repeat of it takes over. */
export const RESUME_AFTER_MS = 2 * 60_000

type Decider = ReturnType<typeof stagedActorOf>

const isDecider = (row: AdsStagedChangeModel, decider: Decider): boolean =>
  row.deciderKind === decider.kind && row.deciderId === decider.id

/** Why a decision could not take the row: it may be the caller's own earlier decision (a retry), or another's. */
function whyNotTaken(
  row: AdsStagedChangeModel,
  decider: Decider,
  decision: DecideStagedChangeInput["decision"],
  now: Date,
): "resume" | DecideStagedChangeOutput | "alreadyDecided" | "expired" {
  // A repeat while the first call may still be running is not a resume (two executions of one approval must never overlap); after the lease the first call is taken as dead.
  if (
    decision === "approve" &&
    row.state === "approving" &&
    isDecider(row, decider)
  ) {
    return now.getTime() - row.updatedAt.getTime() > RESUME_AFTER_MS
      ? "resume"
      : "alreadyDecided"
  }
  const sameDecision =
    decision === "reject"
      ? row.state === "rejected"
      : row.state === "applied" || row.state === "failed"
  if (sameDecision && isDecider(row, decider)) {
    return outputOf(row)
  }
  return row.state === "expired" ||
    (row.state === "pending" && row.expiresAt <= now)
    ? "expired"
    : "alreadyDecided"
}

async function resultRequestIdOf(
  row: AdsStagedChangeModel,
  actor: AdsWriteActor,
): Promise<string | null> {
  const request = await adsChangeRepository.findRequestByKey({
    workspaceId: row.workspaceId,
    ...actorScopeOf(actor),
    procedure: row.procedure,
    idempotencyKey: approvalKeyOf(row),
  })
  return request?.id ?? null
}

/**
 * `ads.decideStagedChange`. The approver must be someone other than the
 * proposer (the same member or token, or the same person behind two
 * identities) and must hold now the permission the change needs. Of two
 * deciders at once exactly one takes the row (one UPDATE); an expired change
 * cannot be taken even before the expiry job marks it. Approving then runs the
 * write; a decide that is repeated by the same decider after a crash resumes
 * it under the same key, and one repeated after the answer returns that answer.
 */
export async function decideAdsStagedChange(
  raw: DecideStagedChangeInput & { workspaceId: string },
  actor: AdsWriteActor,
  caller: ApprovalCaller,
): Promise<DecideStagedChangeOutput> {
  const { workspaceId, id, decision } = raw
  const row = await adsStagedChangeRepository.findById({ workspaceId, id })
  if (!row) {
    return refused(id, "notFound")
  }
  // An approval is a second PERSON's: a workspace token has no individual
  // identity (anyone holding it, the proposer included, could approve with it),
  // so it may reject but never approve. Members, MCP clients and account tokens
  // name their person.
  if (
    !holdsPermissionFor(row.category, caller) ||
    (decision === "approve" &&
      (!actorHasPerson(actor) || row.proposerPersonId === null))
  ) {
    return refused(id, "permissionMissing")
  }
  if (decision === "approve" && !isSecondPerson(row, actor)) {
    return refused(id, "selfApproval")
  }
  const decider = stagedActorOf(actor)
  const now = new Date()
  const taken = await adsStagedChangeRepository.takeForDecision({
    workspaceId,
    id,
    decision: decision === "approve" ? "approving" : "rejected",
    decider,
    now,
  })
  let current = taken
  if (!current) {
    const latest = await adsStagedChangeRepository.findById({ workspaceId, id })
    if (!latest) {
      return refused(id, "notFound")
    }
    const why = whyNotTaken(latest, decider, decision, now)
    if (why !== "resume") {
      return typeof why === "string" ? refused(id, why) : why
    }
    current = latest
  }
  await auditApproval({
    workspaceId,
    actor,
    action: decision === "approve" ? "approved" : "rejected",
    detail: { id, procedure: current.procedure, category: current.category },
  })
  if (decision === "reject") {
    return outputOf(current)
  }
  const output = await executeStaged(current, actor, raw.confirmSpend === true)
  const settled = await settleAfterWrite({
    row: current,
    decider,
    output,
    resultRequestId: await resultRequestIdOf(current, actor),
  })
  // Closed by someone else meanwhile (the stuck-approval sweep): what it stored is the truth.
  const final =
    settled ?? (await adsStagedChangeRepository.findById({ workspaceId, id }))
  return final ? outputOf(final) : refused(id, "notFound")
}
