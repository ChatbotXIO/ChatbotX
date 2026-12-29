import type {
  AdsCreateOwnership,
  AdsCreateResource,
} from "@chatbotx.io/database/partials"
import {
  type AdsCreateFence,
  adsCreateRepository,
} from "@chatbotx.io/database/repositories/ads-create"
import type {
  AdsCreateRequestModel,
  AdsCreateStepModel,
} from "@chatbotx.io/database/types"
import { distributedStore } from "@chatbotx.io/redis"
import { isAdsWritesDisabled } from "../ads-entity-management/write-env"
import { logger } from "../logger"
import { resolveWorkspaceFreezeReasonById } from "../workspace-lifecycle/with-blocked-owner-guard"
import {
  type AdsCreateAdapter,
  type AdsCreateStepContext,
  adsCreateAdapterOf,
} from "./adapter"
import {
  backoffMs,
  KILL_SWITCH_RETRY_MS,
  LEASE_MS,
  LEASE_RENEW_MS,
  MAX_SEND_ATTEMPTS,
  POLLING_HORIZON_MS,
} from "./constants"
import { markedNameOf, markerPrefixOf } from "./markers"

/** How one pass over a request's steps ended. */
type RunEnd =
  | { kind: "done" }
  /** Waiting on a read or a backoff; `polled` counts it toward the polling horizon. */
  | { kind: "wait"; delayMs: number; polled: boolean }
  | { kind: "attention"; code: string }
  /** The lease was lost: another run owns the request now and nothing more is written. */
  | { kind: "lost" }

type RunContext = {
  request: AdsCreateRequestModel
  fence: AdsCreateFence
  adapter: AdsCreateAdapter
  /** Set by the heartbeat when the lease could not be renewed. */
  leaseLost: () => boolean
}

const ownershipOf = (
  resources: readonly AdsCreateResource[],
): AdsCreateOwnership =>
  resources.length > 0 &&
  resources.every((resource) => resource.ownership === "reused")
    ? "reused"
    : "createdHere"

const baseContextOf = (request: AdsCreateRequestModel) => ({
  workspaceId: request.workspaceId,
  requestId: request.id,
  network: request.network,
  adAccountKey: request.adAccountKey,
  connection: { kind: request.connectionKind, id: request.connectionId },
  actor: {
    kind: request.actorKind as "member" | "token",
    id: request.actorId,
  },
})

function stepContextOf(
  request: AdsCreateRequestModel,
  step: AdsCreateStepModel,
  steps: readonly AdsCreateStepModel[],
): AdsCreateStepContext {
  const parent =
    step.parentStepIndex === null
      ? null
      : steps.find((candidate) => candidate.stepIndex === step.parentStepIndex)
  return {
    ...baseContextOf(request),
    step: {
      index: step.stepIndex,
      kind: step.kind,
      name: step.name,
      attempt: step.attempt,
      payload: step.payload,
      parentVendorId: parent?.vendorObjectId ?? null,
    },
    markedName: markedNameOf({
      name: step.name,
      requestId: request.id,
      stepIndex: step.stepIndex,
      attempt: step.attempt,
    }),
  }
}

/**
 * A lost answer is found again by the marker, never by sending again. A COMPLETE
 * read with exactly one match adopts it; several matches are refused and shown
 * to a person; silence (no match, an incomplete read, an error) leaves the step
 * `unknown`, which is never sent.
 */
async function reconcileStep(
  context: RunContext,
  step: AdsCreateStepModel,
  steps: readonly AdsCreateStepModel[],
): Promise<RunEnd | null> {
  const { fence, request } = context
  const stepContext = stepContextOf(request, step, steps)
  let lookup: Awaited<ReturnType<AdsCreateAdapter["findByMarker"]>>
  try {
    lookup = await context.adapter.findByMarker({
      ...stepContext,
      markerPrefix: markerPrefixOf(request.id, step.stepIndex),
    })
  } catch (err) {
    logger.warn(
      { err, requestId: request.id, stepIndex: step.stepIndex },
      "Ads create: the marker lookup failed",
    )
    lookup = { complete: false }
  }
  const from = ["sent", "unknown"] as const
  if (!lookup.complete) {
    await adsCreateRepository.updateStep(fence, step.stepIndex, {
      from,
      to: "unknown",
      code: "readIncomplete",
      stampRead: true,
    })
    return {
      kind: "wait",
      delayMs: backoffMs(request.pollCount + 1),
      polled: true,
    }
  }
  const [match, ...others] = lookup.matches
  if (match && others.length === 0) {
    const moved = await adsCreateRepository.updateStep(fence, step.stepIndex, {
      from,
      to: "adopted",
      vendorObjectId: match.vendorObjectId,
      resources: match.resources,
      ownership: ownershipOf(match.resources),
      code: null,
      stampRead: true,
    })
    return moved ? null : { kind: "lost" }
  }
  if (match) {
    await adsCreateRepository.updateStep(fence, step.stepIndex, {
      from,
      to: "ambiguous",
      // Every match is kept so a person sees all of them.
      resources: lookup.matches.flatMap((found) => found.resources),
      code: "severalMatches",
      stampRead: true,
    })
    return { kind: "attention", code: "severalMatches" }
  }
  await adsCreateRepository.updateStep(fence, step.stepIndex, {
    from,
    to: "unknown",
    code: "notFoundYet",
    emptyRead: true,
  })
  return {
    kind: "wait",
    delayMs: backoffMs(request.pollCount + 1),
    polled: true,
  }
}

/** Probe of the shared store the send path leans on: a store that cannot answer means no send (fail closed). */
async function isWriteStoreAvailable(): Promise<boolean> {
  try {
    await distributedStore.getKeyOwner("ads:create-store-probe")
    return true
  } catch (err) {
    logger.warn({ err }, "Ads create: the shared store is unavailable")
    return false
  }
}

/**
 * Sends one step whose row says `intent`: the row moves to `sent` BEFORE the
 * send (fenced by the lease and the purge fence, so a worker that lost its
 * lease sends nothing), and the answer is stored forward-only. A send whose
 * answer cannot be stored leaves the step `sent`: the next run adopts the
 * object by its marker.
 */
async function sendStep(
  context: RunContext,
  step: AdsCreateStepModel,
  steps: readonly AdsCreateStepModel[],
): Promise<RunEnd | null> {
  const { fence, request } = context
  if (isAdsWritesDisabled()) {
    return { kind: "wait", delayMs: KILL_SWITCH_RETRY_MS, polled: false }
  }
  if (!(await isWriteStoreAvailable())) {
    return { kind: "wait", delayMs: backoffMs(1), polled: false }
  }
  const marked = await adsCreateRepository.updateStep(fence, step.stepIndex, {
    from: ["intent"],
    to: "sent",
    stampFirstSent: true,
  })
  if (!marked || context.leaseLost()) {
    return { kind: "lost" }
  }
  let outcome: Awaited<ReturnType<AdsCreateAdapter["send"]>>
  try {
    outcome = await context.adapter.send(stepContextOf(request, step, steps))
  } catch (err) {
    logger.warn(
      { err, requestId: request.id, stepIndex: step.stepIndex },
      "Ads create: the send threw; the object may exist",
    )
    outcome = { kind: "unknown", code: "sendError" }
  }
  if (outcome.kind === "created") {
    const stored = await adsCreateRepository.updateStep(fence, step.stepIndex, {
      from: ["sent"],
      to: "created",
      vendorObjectId: outcome.vendorObjectId,
      resources: outcome.resources,
      ownership: ownershipOf(outcome.resources),
      code: null,
    })
    return stored ? null : { kind: "lost" }
  }
  if (outcome.kind === "refused") {
    const retry = outcome.retryable && step.attempt < MAX_SEND_ATTEMPTS
    const stored = await adsCreateRepository.updateStep(fence, step.stepIndex, {
      from: ["sent"],
      to: retry ? "refused" : "failed",
      code: outcome.code,
    })
    if (!stored) {
      return { kind: "lost" }
    }
    return retry
      ? { kind: "wait", delayMs: backoffMs(step.attempt), polled: false }
      : { kind: "attention", code: outcome.code }
  }
  const stored = await adsCreateRepository.updateStep(fence, step.stepIndex, {
    from: ["sent"],
    to: "unknown",
    code: outcome.code,
  })
  return stored
    ? { kind: "wait", delayMs: backoffMs(request.pollCount + 1), polled: true }
    : { kind: "lost" }
}

const listStepsOf = async (request: AdsCreateRequestModel) =>
  await adsCreateRepository.listSteps({
    workspaceId: request.workspaceId,
    requestId: request.id,
  })

/** One pass over the steps in order, stopping at the first step that is not complete. */
async function runSteps(context: RunContext): Promise<RunEnd> {
  const { request } = context
  const steps = await listStepsOf(request)
  for (const step of steps) {
    if (context.leaseLost()) {
      return { kind: "lost" }
    }
    let current = step
    if (
      current.state === "created" ||
      current.state === "adopted" ||
      current.state === "removed"
    ) {
      continue
    }
    if (current.state === "failed") {
      return { kind: "attention", code: current.code ?? "failed" }
    }
    if (current.state === "ambiguous") {
      return { kind: "attention", code: "severalMatches" }
    }
    if (current.state === "sent" || current.state === "unknown") {
      const end = await reconcileStep(context, current, steps)
      if (end) {
        return end
      }
      // The adopted object is the parent of the steps after it: they read its id from the list.
      steps.splice(0, steps.length, ...(await listStepsOf(request)))
      continue
    }
    if (current.state === "refused") {
      // A definite refusal: nothing was created, so a new attempt (new marker) may be sent.
      const reopened = await adsCreateRepository.updateStep(
        context.fence,
        current.stepIndex,
        { from: ["refused"], to: "intent", attempt: current.attempt + 1 },
      )
      if (!reopened) {
        return { kind: "lost" }
      }
      current = { ...current, state: "intent", attempt: current.attempt + 1 }
    }
    const end = await sendStep(context, current, steps)
    if (end) {
      return end
    }
    // The step now holds an object: the later steps read its id from the list.
    steps.splice(0, steps.length, ...(await listStepsOf(request)))
  }
  return { kind: "done" }
}

async function finish(
  context: RunContext,
  end: Exclude<RunEnd, { kind: "lost" }>,
  now: Date,
): Promise<void> {
  const { fence, request } = context
  if (end.kind === "done") {
    const steps = await adsCreateRepository.listSteps({
      workspaceId: request.workspaceId,
      requestId: request.id,
    })
    await adsCreateRepository.finishRun(fence, {
      state: "done",
      result: {
        steps: steps.map((step) => ({
          stepIndex: step.stepIndex,
          kind: step.kind,
          vendorObjectId: step.vendorObjectId,
        })),
      },
    })
    return
  }
  if (end.kind === "attention") {
    await adsCreateRepository.finishRun(fence, {
      state: "needsAttention",
      result: { code: end.code },
    })
    return
  }
  const pollingStartedAt = request.pollingStartedAt ?? now
  if (
    end.polled &&
    now.getTime() - pollingStartedAt.getTime() > POLLING_HORIZON_MS
  ) {
    // Past the horizon the request waits for a person ("look again").
    await adsCreateRepository.finishRun(fence, {
      state: "needsAttention",
      result: { code: "unresolved" },
    })
    return
  }
  await adsCreateRepository.finishRun(fence, {
    state: "queued",
    nextRunAt: new Date(now.getTime() + end.delayMs),
    polled: end.polled,
  })
}

/**
 * The worker's run of one create request. It takes the request's lease (a
 * second job for it, an older dispatch generation or a request not due does
 * nothing), checks that the workspace, connection and grants still allow it,
 * then works the steps in order: `sent`/`unknown` steps are READ first (adopt by
 * marker), a `refused` step may be sent again, an `intent` step is sent. Every
 * write is fenced by the lease; a lost lease stops the run silently.
 */
export async function runAdsCreateRequest(job: {
  workspaceId: string
  requestId: string
  dispatchCount: number
}): Promise<void> {
  const now = new Date()
  const leaseToken = globalThis.crypto.randomUUID()
  const request = await adsCreateRepository.takeLease({
    workspaceId: job.workspaceId,
    id: job.requestId,
    leaseToken,
    leaseMs: LEASE_MS,
    now,
    dispatchCount: job.dispatchCount,
  })
  if (!request) {
    return
  }
  const fence: AdsCreateFence = {
    workspaceId: request.workspaceId,
    requestId: request.id,
    leaseToken,
  }
  let lost = false
  const heartbeat = setInterval(() => {
    adsCreateRepository
      .renewLease({ ...fence, leaseMs: LEASE_MS })
      .then((kept) => {
        lost ||= !kept
      })
      .catch((err: unknown) => {
        logger.warn(
          { err, requestId: request.id },
          "Ads create: lease not renewed",
        )
      })
  }, LEASE_RENEW_MS)
  try {
    const adapter = adsCreateAdapterOf(request.kind)
    if (!adapter) {
      await adsCreateRepository.finishRun(fence, {
        state: "needsAttention",
        result: { code: "createNotSupported" },
      })
      return
    }
    const context: RunContext = {
      request,
      fence,
      adapter,
      leaseLost: () => lost,
    }
    if (
      (await resolveWorkspaceFreezeReasonById(request.workspaceId)).freezeReason
    ) {
      // Blocked owner or purge: give the lease up and look again later; nothing is sent.
      await adsCreateRepository.finishRun(fence, {
        state: "queued",
        nextRunAt: new Date(now.getTime() + KILL_SWITCH_RETRY_MS),
      })
      return
    }
    const access = await adapter.checkAccess(baseContextOf(request))
    if (access !== "ok") {
      await adsCreateRepository.finishRun(fence, {
        state: "needsAttention",
        result: { code: access },
      })
      return
    }
    const end = await runSteps(context)
    if (end.kind === "lost" || lost) {
      return
    }
    await finish(context, end, now)
  } catch (err) {
    // The lease runs out and the sweep dispatches the request again; steps left `sent` are read first.
    logger.error(
      { err, workspaceId: request.workspaceId, requestId: request.id },
      "Ads create: run failed",
    )
    throw err
  } finally {
    clearInterval(heartbeat)
  }
}
