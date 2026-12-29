import { adsCreateRepository } from "@chatbotx.io/database/repositories/ads-create"
import type {
  AdsCreateRequestModel,
  AdsCreateStepModel,
} from "@chatbotx.io/database/types"
import { notFoundException } from "../errors"
import { NOT_FOUND_YET_AFTER_MS, NOT_FOUND_YET_EMPTY_READS } from "./constants"
import type { CreateRequestView } from "./schema"

const UNRESOLVED_STATES = new Set(["sent", "unknown"])

/** Two empty reads and ten minutes: what the screen may call "not found yet". Display only. */
const isNotFoundYet = (step: AdsCreateStepModel, now: Date): boolean =>
  step.state === "unknown" &&
  step.emptyReads >= NOT_FOUND_YET_EMPTY_READS &&
  step.firstSentAt !== null &&
  now.getTime() - step.firstSentAt.getTime() >= NOT_FOUND_YET_AFTER_MS

/** A request as the API and the screen show it, derived from its rows alone. */
export function viewOfRequest(
  request: AdsCreateRequestModel,
  steps: readonly AdsCreateStepModel[],
  now: Date = new Date(),
): CreateRequestView {
  const lookAgain = steps.some((step) => UNRESOLVED_STATES.has(step.state))
  const isIdle =
    request.leaseUntil === null || request.leaseUntil.getTime() < now.getTime()
  const code =
    request.state === "needsAttention" &&
    typeof request.result?.code === "string"
      ? request.result.code
      : null
  return {
    requestId: request.id,
    kind: request.kind,
    network: request.network,
    adAccountId: request.adAccountKey,
    state: request.state,
    steps: steps.map((step) => ({
      stepIndex: step.stepIndex,
      kind: step.kind,
      name: step.name,
      state: step.state,
      ownership: step.ownership,
      vendorObjectId: step.vendorObjectId,
      code: step.code,
      notFoundYet: isNotFoundYet(step, now),
    })),
    canResume:
      request.state === "needsAttention" &&
      isIdle &&
      !steps.some((step) => step.state === "ambiguous"),
    canRemove:
      isIdle &&
      steps.some(
        (step) =>
          step.state !== "removed" &&
          (step.state === "created" ||
            step.state === "adopted" ||
            step.state === "intent" ||
            step.state === "refused" ||
            step.state === "failed"),
      ),
    lookAgain,
    code,
  }
}

/** `ads.getCreateRequest`: the request of this workspace, with its parts. */
export async function getAdsCreateRequest(input: {
  workspaceId: string
  requestId: string
}): Promise<CreateRequestView> {
  const request = await adsCreateRepository.findRequest({
    workspaceId: input.workspaceId,
    id: input.requestId,
  })
  if (!request) {
    throw notFoundException("Create request not found")
  }
  const steps = await adsCreateRepository.listSteps({
    workspaceId: input.workspaceId,
    requestId: request.id,
  })
  return viewOfRequest(request, steps)
}
