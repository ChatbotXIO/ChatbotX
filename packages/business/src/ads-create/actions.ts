import {
  adsCommitmentRepository,
  adsCreateRepository,
} from "@chatbotx.io/database/repositories/ads-create"
import type {
  AdsCreateRequestModel,
  AdsCreateStepModel,
} from "@chatbotx.io/database/types"
import { admitWriteCall } from "../ads-entity-management/write-admission"
import { isAdsWritesDisabled } from "../ads-entity-management/write-env"
import { adsWriteException } from "../ads-entity-management/write-errors"
import { ChatbotXException, notFoundException } from "../errors"
import { logger } from "../logger"
import { resolveWorkspaceFreezeReasonById } from "../workspace-lifecycle/with-blocked-owner-guard"
import { type AdsCreateAdapter, adsCreateAdapterOf } from "./adapter"
import { LEASE_MS } from "./constants"
import { dispatchRequest } from "./dispatch"
import type { CreateRequestView, RemoveCreatedPartsOutput } from "./schema"
import { viewOfRequest } from "./view"

const conflict = (code: string, message: string) =>
  new ChatbotXException(message, code, 409)

async function currentView(
  workspaceId: string,
  requestId: string,
): Promise<CreateRequestView> {
  const request = await adsCreateRepository.findRequest({
    workspaceId,
    id: requestId,
  })
  if (!request) {
    throw notFoundException("Create request not found")
  }
  return viewOfRequest(
    request,
    await adsCreateRepository.listSteps({ workspaceId, requestId }),
  )
}

/**
 * `ads.resumeCreate`, by a person or an agent: a part refused for good gets a
 * new attempt (a new marker, so an object that appears late is still found
 * and adopted, never duplicated); a part that is `sent` or `unknown` is only
 * READ again, never sent; several matches (`ambiguous`) are refused. The
 * request goes back to the queue; the worker re-checks the workspace, the
 * connection and the grants.
 */
export async function resumeAdsCreate(input: {
  workspaceId: string
  requestId: string
}): Promise<CreateRequestView> {
  const { workspaceId, requestId } = input
  if ((await resolveWorkspaceFreezeReasonById(workspaceId)).freezeReason) {
    throw conflict(
      "workspaceFrozen",
      "This workspace cannot create ads right now",
    )
  }
  const resumed = await adsCreateRepository.withIdleRequest(
    { workspaceId, id: requestId },
    async (client, request) => {
      if (request.state === "stopped") {
        throw conflict(
          "createStopped",
          "This create was cleaned up and cannot be resumed",
        )
      }
      if (request.state !== "needsAttention") {
        throw conflict(
          "createNotWaiting",
          "This create is not waiting for a person",
        )
      }
      const steps = await adsCreateRepository.listSteps(
        { workspaceId, requestId },
        client,
      )
      if (steps.some((step) => step.state === "ambiguous")) {
        throw conflict(
          "createAmbiguous",
          "Several objects at the network carry this create's marker: check them in the network's own tool first",
        )
      }
      for (const step of steps.filter(
        (candidate) => candidate.state === "failed",
      )) {
        await adsCreateRepository.updateStepUnderLock(
          client,
          { workspaceId, requestId },
          step.stepIndex,
          { from: ["failed"], to: "intent", attempt: step.attempt + 1 },
        )
      }
      await adsCreateRepository.requeue(client, { id: requestId })
      return true
    },
  )
  if (resumed === null) {
    // Either gone, or a worker holds it right now.
    const exists = await adsCreateRepository.findRequest({
      workspaceId,
      id: requestId,
    })
    if (!exists) {
      throw notFoundException("Create request not found")
    }
    throw adsWriteException("inProgress")
  }
  try {
    await dispatchRequest({ workspaceId, id: requestId })
  } catch (err) {
    logger.warn(
      { err, requestId },
      "Ads create: resume not handed to the queue yet; the sweep will",
    )
  }
  return await currentView(workspaceId, requestId)
}

type Kept = RemoveCreatedPartsOutput["kept"][number]
type Removed = RemoveCreatedPartsOutput["removed"][number]

const summaryOf = (step: AdsCreateStepModel) => ({
  stepIndex: step.stepIndex,
  kind: step.kind,
  name: step.name,
})

/**
 * `ads.removeCreatedParts`: deletes, at the network, the parts THIS request
 * made. The request is first durably `stopped` under a lease (a worker in the
 * middle of a send blocks the call: nothing is created behind the cleanup's
 * back, and nothing ever is again), access is checked, and parts are removed
 * newest first. A resource the request only reused is never deleted; one the
 * network says is still in use is kept; a part that may exist but was never
 * confirmed is reported, not guessed at. A part's reserved budget is released
 * only for a part that is proven gone.
 */
export async function removeAdsCreatedParts(input: {
  workspaceId: string
  requestId: string
}): Promise<RemoveCreatedPartsOutput> {
  const { workspaceId, requestId } = input
  const existing = await adsCreateRepository.findRequest({
    workspaceId,
    id: requestId,
  })
  if (!existing) {
    throw notFoundException("Create request not found")
  }
  const adapter = adsCreateAdapterOf(existing.kind)
  if (!adapter) {
    throw conflict(
      "createNotSupported",
      "This kind of ad cannot be cleaned up here yet",
    )
  }
  // The same gates as accepting a create: a frozen workspace and the write admission (switch, store, calls a minute).
  if ((await resolveWorkspaceFreezeReasonById(workspaceId)).freezeReason) {
    throw conflict(
      "workspaceFrozen",
      "This workspace cannot change ads right now",
    )
  }
  const admission = await admitWriteCall({ workspaceId })
  if (!admission.admitted) {
    throw new ChatbotXException(
      "Ad changes are paused or limited right now. Try again in a moment.",
      admission.reason === "workspaceLimit"
        ? "throttled"
        : "providerUnavailable",
      admission.reason === "workspaceLimit" ? 429 : 503,
    )
  }
  const leaseToken = globalThis.crypto.randomUUID()
  const request = await adsCreateRepository.takeCleanupLease({
    workspaceId,
    id: requestId,
    leaseToken,
    leaseMs: LEASE_MS,
  })
  if (!request) {
    throw adsWriteException("inProgress")
  }
  const fence = { workspaceId, requestId, leaseToken }
  const removed: Removed[] = []
  const kept: Kept[] = []
  try {
    const access = await adapter.checkAccess({
      workspaceId,
      requestId,
      network: request.network,
      adAccountKey: request.adAccountKey,
      connection: { kind: request.connectionKind, id: request.connectionId },
      actor: {
        kind: request.actorKind as "member" | "token",
        id: request.actorId,
      },
    })
    const steps = await adsCreateRepository.listSteps({
      workspaceId,
      requestId,
    })
    // A cleanup that outlives its lease stops: another cleanup may own the request by now.
    let holdsLease = true
    for (const step of [...steps].reverse()) {
      if (step.state === "removed") {
        continue
      }
      holdsLease =
        holdsLease &&
        (await adsCreateRepository.renewLease({ ...fence, leaseMs: LEASE_MS }))
      if (
        step.state === "intent" ||
        step.state === "refused" ||
        step.state === "failed"
      ) {
        // Nothing was ever made for it: its reservation goes back.
        if (holdsLease) {
          await settleStepRemoval(fence, step)
        }
        continue
      }
      if (step.state !== "created" && step.state !== "adopted") {
        kept.push({ ...summaryOf(step), reason: "unresolved" })
        continue
      }
      if (access !== "ok" || !holdsLease) {
        kept.push({ ...summaryOf(step), reason: "failed" })
        continue
      }
      const outcome = await removeStepResources(
        request,
        adapter,
        step,
        async () =>
          // A switch flipped mid-cleanup stops the next delete.
          !isAdsWritesDisabled() &&
          (await adsCreateRepository.renewLease({
            ...fence,
            leaseMs: LEASE_MS,
          })),
      )
      if (outcome === "removed") {
        // Removed at the network; the row follows only while the lease holds.
        holdsLease = await settleStepRemoval(fence, step)
        removed.push({
          ...summaryOf(step),
          vendorObjectId: step.vendorObjectId,
        })
      } else {
        kept.push({ ...summaryOf(step), reason: outcome })
      }
    }
  } finally {
    await adsCreateRepository.finishRun(fence, {
      state: "stopped",
      result: { cleanup: { removed: removed.length, kept: kept.length } },
    })
  }
  return { ...(await currentView(workspaceId, requestId)), removed, kept }
}

async function settleStepRemoval(
  fence: { workspaceId: string; requestId: string; leaseToken: string },
  step: AdsCreateStepModel,
): Promise<boolean> {
  const settled = await adsCreateRepository.withFence(fence, async (client) => {
    await adsCreateRepository.updateStepUnderLock(
      client,
      fence,
      step.stepIndex,
      {
        from: ["intent", "refused", "failed", "created", "adopted"],
        to: "removed",
      },
    )
    await adsCommitmentRepository.releaseOfRequest(client, {
      workspaceId: fence.workspaceId,
      requestId: fence.requestId,
      stepIndex: step.stepIndex,
    })
    return true
  })
  return settled === true
}

/** Removes the resources a step made, newest first. Returns `removed`, or why something stays. A resource the request only reused is never touched. */
async function removeStepResources(
  request: AdsCreateRequestModel,
  adapter: AdsCreateAdapter,
  step: AdsCreateStepModel,
  holdsLease: () => Promise<boolean>,
): Promise<"removed" | Kept["reason"]> {
  const resources =
    step.resources.length > 0
      ? step.resources
      : [
          {
            kind: step.kind,
            vendorId: step.vendorObjectId ?? "",
            parentVendorId: null,
            ownership: step.ownership,
          },
        ]
  let removedAny = false
  for (const resource of [...resources].reverse()) {
    if (resource.ownership === "reused") {
      continue
    }
    // A cleanup that lost its lease between two resources of one step stops there.
    if (!(await holdsLease())) {
      return "failed"
    }
    let outcome: Awaited<ReturnType<AdsCreateAdapter["remove"]>>
    try {
      outcome = await adapter.remove({
        workspaceId: request.workspaceId,
        requestId: request.id,
        network: request.network,
        adAccountKey: request.adAccountKey,
        connection: { kind: request.connectionKind, id: request.connectionId },
        actor: {
          kind: request.actorKind as "member" | "token",
          id: request.actorId,
        },
        resource,
      })
    } catch (err) {
      logger.warn({ err, requestId: request.id }, "Ads create: remove threw")
      outcome = "failed"
    }
    if (outcome === "inUse" || outcome === "failed") {
      return outcome
    }
    removedAny = true
  }
  return removedAny ? "removed" : "reused"
}
