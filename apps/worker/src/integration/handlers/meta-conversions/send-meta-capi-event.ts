import {
  type MetaCapiLease,
  metaConversionsService,
  withBlockedOwnerGuard,
} from "@chatbotx.io/business"
import { deliverClaimedMetaCapiEvent } from "@chatbotx.io/business/meta-conversions/delivery"
import type { IntegrationJobSendMetaCapiEvent } from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { isFinalAttempt } from "../../../lib/job-attempts"
import { refreshScopeCache } from "./capi-scope-checkers"

type SendMetaCapiEventData = IntegrationJobSendMetaCapiEvent["data"]

/**
 * One send attempt of one event generation. Exactly one worker holds the lease:
 * a stale job (older generation), a duplicate delivery or the sweeper claims
 * nothing and sends nothing. The delivery itself is shared with the manual
 * send (`deliverClaimedMetaCapiEvent`); this job uses the `queued` policy: a
 * retryable failure gives the lease back and rethrows for BullMQ's retry, and
 * on the last BullMQ attempt, and for every terminal failure, the event is failed.
 */
export async function handleSendMetaCapiEvent(
  data: SendMetaCapiEventData,
  job: Job,
): Promise<void> {
  await withBlockedOwnerGuard(data.workspaceId, async () => {
    const lease: MetaCapiLease = {
      id: data.metaCapiEventId,
      workspaceId: data.workspaceId,
      claimToken: crypto.randomUUID(),
    }
    // A job queued before generations existed carries no `attempt`: generation 0.
    const event = await metaConversionsService.claimForSending({
      ...lease,
      attempt: data.attempt ?? 0,
    })
    if (!event) {
      return
    }
    await deliverClaimedMetaCapiEvent({
      event,
      lease,
      mode: "queued",
      finalAttempt: isFinalAttempt(job),
      refreshScopeCache,
    })
  })
}
