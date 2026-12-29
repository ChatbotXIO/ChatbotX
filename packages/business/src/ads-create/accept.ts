import type { AdsBudgetKind } from "@chatbotx.io/database/partials"
import { adsCreateRepository } from "@chatbotx.io/database/repositories/ads-create"
import { metaCurrencyDecimals } from "@chatbotx.io/integration-facebook-ads"
import {
  type BudgetResource,
  evaluateExposure,
  loadGuardSettings,
} from "../ads-entity-management/activation"
import { parseAmount } from "../ads-entity-management/spend-guard"
import { admitWriteCall } from "../ads-entity-management/write-admission"
import {
  type AdsWriteActor,
  fingerprintOf,
} from "../ads-entity-management/write-claim"
import { adsWriteException } from "../ads-entity-management/write-errors"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import { resolveWorkspaceFreezeReasonById } from "../workspace-lifecycle/with-blocked-owner-guard"
import { adsCreateAdapterOf } from "./adapter"
import { dispatchRequest } from "./dispatch"

export type AdsCreateStepInput = {
  kind: string
  /** The seller's name; the marker is added when it is sent. */
  name: string
  payload: Record<string, unknown>
  /** Index of the step whose object this one needs (an earlier step). */
  parentStepIndex?: number
}

/** The daily money one step puts at stake, declared before anything is sent. */
export type AdsCreateBudgetInput = {
  stepIndex: number
  /** Which resource of the step holds the money. */
  budgetKind: AdsBudgetKind
  currency: string
  /** Major units of the currency as text (`"50000"`, `"10.50"`). */
  dailyAmount: string
}

export type AcceptAdsCreateInput = {
  workspaceId: string
  /** The family of create (selects the adapter). */
  kind: string
  network: string
  adAccountKey: string
  /** The authorization the request is made with; every lease checks it again. */
  connection: { kind: string; id: string }
  steps: readonly AdsCreateStepInput[]
  budgets?: readonly AdsCreateBudgetInput[]
  /** Only after a person confirmed the spend warning. */
  confirmSpend?: boolean
}

export type AcceptAdsCreateResult = {
  requestId: string
  /** True when the key had already been used: the answer is the stored request, nothing new was made. */
  replay: boolean
}

const MAX_KEY_LENGTH = 255

const refusal = (code: string, message: string, status = 409) =>
  new ChatbotXException(message, code, status)

function assertValidInput(input: AcceptAdsCreateInput): void {
  if (input.steps.length === 0) {
    throw refusal("invalidCreate", "A create needs at least one step", 400)
  }
  input.steps.forEach((step, index) => {
    if (
      step.parentStepIndex !== undefined &&
      !(step.parentStepIndex >= 0 && step.parentStepIndex < index)
    ) {
      throw refusal(
        "invalidCreate",
        "A step can only depend on an earlier step",
        400,
      )
    }
  })
}

/** Declared budgets as exact minor units; one that does not parse is refused (never rounded). */
function budgetResourcesOf(input: AcceptAdsCreateInput): {
  resources: BudgetResource[]
  rows: {
    stepIndex: number
    budgetKind: AdsBudgetKind
    currency: string
    dailyMinor: string
  }[]
} {
  const resources: BudgetResource[] = []
  const rows: {
    stepIndex: number
    budgetKind: AdsBudgetKind
    currency: string
    dailyMinor: string
  }[] = []
  for (const budget of input.budgets ?? []) {
    const decimals = metaCurrencyDecimals(budget.currency)
    const minor = parseAmount(budget.dailyAmount, decimals)
    if (
      minor === null ||
      budget.stepIndex < 0 ||
      budget.stepIndex >= input.steps.length
    ) {
      throw refusal(
        "invalidCreate",
        `The budget of step ${budget.stepIndex} is not a valid amount for ${budget.currency}`,
        400,
      )
    }
    const currency = budget.currency.toUpperCase()
    resources.push({
      network: input.network,
      adAccountKey: input.adAccountKey,
      resourceKey: `pending:new:${budget.stepIndex}`,
      currency,
      decimals,
      dailyMinor: minor,
      contributors: [],
    })
    rows.push({
      stepIndex: budget.stepIndex,
      budgetKind: budget.budgetKind,
      currency,
      dailyMinor: minor.toString(),
    })
  }
  return { resources, rows }
}

/**
 * Accepts a multi-step create: the request, every step (inserted before its
 * send) and the budgets it reserves are claimed in ONE commit, which is also
 * the outbox, so a crash after the commit cannot lose the request. The key is
 * mandatory: the same key answers with the stored request (nothing is made
 * twice), another input with the same key is `idempotencyKeyReused`. Nothing is
 * sent here: a worker does that (`runAdsCreateRequest`).
 *
 * Every create is paused at the network; turning it on is `ads.updateEntityStatus`
 * (the activation guard), never part of a create.
 */
export async function acceptAdsCreate(
  input: AcceptAdsCreateInput,
  actor: AdsWriteActor,
  options: { idempotencyKey: string },
): Promise<AcceptAdsCreateResult> {
  const idempotencyKey = options.idempotencyKey.trim()
  if (idempotencyKey === "" || idempotencyKey.length > MAX_KEY_LENGTH) {
    throw refusal(
      "idempotencyKeyRequired",
      "A create needs an Idempotency-Key (1 to 255 characters)",
      400,
    )
  }
  assertValidInput(input)
  if (!adsCreateAdapterOf(input.kind)) {
    throw refusal(
      "createNotSupported",
      "This kind of ad cannot be created here yet",
      422,
    )
  }
  const { workspaceId } = input
  const scope = {
    workspaceId,
    ...(actor.via === "builder"
      ? { actorKind: "member", actorId: actor.userId }
      : { actorKind: "token", actorId: actor.credentialId }),
    kind: input.kind,
  }
  const fingerprint = await fingerprintOf([
    input.kind,
    input.network,
    input.adAccountKey,
    input.connection,
    input.steps,
    input.budgets ?? [],
  ])
  // A key already used answers with its request before anything else is asked: a retry is not a new write.
  const stored = await adsCreateRepository.findRequestByKey({
    ...scope,
    idempotencyKey,
  })
  if (stored) {
    return replayOf(stored, fingerprint)
  }
  if ((await resolveWorkspaceFreezeReasonById(workspaceId)).freezeReason) {
    throw refusal(
      "workspaceFrozen",
      "This workspace cannot create ads right now",
    )
  }
  const admission = await admitWriteCall({ workspaceId })
  if (!admission.admitted) {
    throw refusal(
      admission.reason === "workspaceLimit"
        ? "throttled"
        : "providerUnavailable",
      "Ad changes are paused or limited right now. Try again in a moment.",
      admission.reason === "workspaceLimit" ? 429 : 503,
    )
  }
  const { resources, rows } = budgetResourcesOf(input)
  // Read before the spend lock is taken (see `evaluateExposure`).
  const settings = await loadGuardSettings(workspaceId)
  const accepted = await adsCreateRepository.acceptRequest(
    {
      ...scope,
      idempotencyKey,
      fingerprint,
      network: input.network,
      adAccountKey: input.adAccountKey,
      connectionKind: input.connection.kind,
      connectionId: input.connection.id,
      payload: { steps: input.steps.length, budgets: input.budgets ?? [] },
      steps: input.steps.map((step, index) => ({
        stepIndex: index,
        parentStepIndex: step.parentStepIndex ?? null,
        kind: step.kind,
        name: step.name,
        payload: step.payload,
      })),
      commitments: rows,
    },
    {
      // Under the workspace's spend lock, before any insert: the same judgement as a turn-on.
      guard: async (client) => {
        if (resources.length === 0) {
          return null
        }
        const verdict = await evaluateExposure(client, {
          workspaceId,
          resources,
          settings,
          now: new Date(),
        })
        if (verdict.refused) {
          return verdict.refused
        }
        return verdict.warning && input.confirmSpend !== true
          ? "confirmSpendRequired"
          : null
      },
    },
  )
  if (accepted.kind === "workspaceUnavailable") {
    throw refusal(
      "workspaceFrozen",
      "This workspace cannot create ads right now",
    )
  }
  if (accepted.kind === "refused") {
    throw refusal(accepted.reason, SPEND_REFUSALS[accepted.reason] ?? "Refused")
  }
  if (accepted.kind === "existing") {
    return replayOf(accepted.request, fingerprint)
  }
  // Best effort: the sweep hands over a request this call could not.
  try {
    await dispatchRequest(accepted.request)
  } catch (err) {
    logger.warn(
      { err, requestId: accepted.request.id },
      "Ads create: not handed to the queue yet; the sweep will",
    )
  }
  return { requestId: accepted.request.id, replay: false }
}

const SPEND_REFUSALS: Record<string, string> = {
  aboveMaximum:
    "The budget is above the maximum set for this workspace, so nothing was created.",
  confirmSpendRequired:
    "The budget is much higher than your usual daily spend. Confirm it to create the ad.",
  maximumUnverifiable:
    "The budget cannot be checked against the workspace's spend limit, so nothing was created.",
}

function replayOf(
  stored: { id: string; fingerprint: string },
  fingerprint: string,
): AcceptAdsCreateResult {
  if (stored.fingerprint !== fingerprint) {
    throw adsWriteException("keyReused")
  }
  return { requestId: stored.id, replay: true }
}
