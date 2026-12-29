import { isErasedLeadEvent } from "@chatbotx.io/database/partials"
import { googleAdsConversionEventRepository } from "@chatbotx.io/database/repositories"
import { googleAdsConversionService } from "../google-ads/service"
import { eventActionRefusedError } from "../meta-conversions/event-action-refusal"
import {
  type EventActions,
  type MetaCapiEventActionResult,
  NO_EVENT_ACTIONS,
  retryMetaCapiEvent,
} from "../meta-conversions/retry"
import { parseConversionPublicId } from "./event-sources"

type EventRequest = { workspaceId: string; id: string }

/** A Google Ads event is never sent as a new copy: only a failed one is retried. */
const GOOGLE_NO_RESEND = { allowed: false, reason: "notMetaEvent" } as const

/**
 * Retry of one event of the Events list: a Meta event (`mc_…`) by the Meta
 * rules, a failed Google Ads conversion (`ga_…`) redriven once as a new
 * attempt. Every other id (`ac_…`, `tt_…`) is `notMetaEvent`. A refusal
 * throws the same `eventActionRefusedError` either way, so callers settle
 * both alike.
 */
export async function retryConversionEvent(
  input: EventRequest,
): Promise<MetaCapiEventActionResult> {
  const parsed = parseConversionPublicId(input.id)
  if (parsed?.prefix !== "ga") {
    return await retryMetaCapiEvent(input)
  }
  const event = await googleAdsConversionEventRepository.findWorkspaceEvent({
    id: parsed.rawId,
    workspaceId: input.workspaceId,
  })
  if (!event) {
    throw eventActionRefusedError("notFound")
  }
  if (event.status !== "failed" || isErasedLeadEvent(event)) {
    throw eventActionRefusedError("notFailed")
  }
  const result = await googleAdsConversionService.retry({
    id: parsed.rawId,
    workspaceId: input.workspaceId,
  })
  if (result.status !== "retried") {
    // It was failed a moment ago: another click moved it first.
    throw eventActionRefusedError("alreadyRetrying")
  }
  return { id: input.id, status: "pending", enqueued: true, duplicate: false }
}

/** Retry and Send as new event of a Google Ads event: Retry for a failed one, never a copy. */
export async function describeGoogleEventActions(
  input: EventRequest,
): Promise<EventActions> {
  const parsed = parseConversionPublicId(input.id)
  if (parsed?.prefix !== "ga") {
    return NO_EVENT_ACTIONS
  }
  const event = await googleAdsConversionEventRepository.findWorkspaceEvent({
    id: parsed.rawId,
    workspaceId: input.workspaceId,
  })
  return {
    retry:
      event?.status === "failed" && !isErasedLeadEvent(event)
        ? { allowed: true }
        : { allowed: false, reason: "notFailed" },
    resend: GOOGLE_NO_RESEND,
  }
}
