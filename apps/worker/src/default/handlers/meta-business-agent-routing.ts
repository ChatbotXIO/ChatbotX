import { clearInferredOwnerLabels } from "@chatbotx.io/business"
import type {
  JobMetaClearInferredOwnerLabels,
  JobMetaRoutingRefresh,
} from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"
import { refreshWhatsappRoutingRoles } from "../../meta-business-agent/routing"

/**
 * `metaRoutingRefresh` job: re-reads the roles a number holds, so the next
 * automatic take sees a fresh answer. A provider error rethrows (the sync has
 * stored `lastSyncFailedAt`, so the answer stays "not fresh" and no take runs on
 * it) and BullMQ retries.
 */
export async function refreshMetaRoutingRoles(
  data: JobMetaRoutingRefresh["data"],
): Promise<void> {
  await refreshWhatsappRoutingRoles(data)
}

/**
 * `metaClearInferredOwnerLabels` job: forgets the owner labels that were only
 * guessed while the agent answered everyone (see `clearInferredOwnerLabels`).
 */
export async function clearMetaInferredOwnerLabels(
  data: JobMetaClearInferredOwnerLabels["data"],
): Promise<void> {
  const cleared = await clearInferredOwnerLabels(data)
  if (cleared > 0) {
    logger.info(
      { inboxId: data.inboxId, cleared },
      "Cleared the inferred owner labels of an inbox",
    )
  }
}
