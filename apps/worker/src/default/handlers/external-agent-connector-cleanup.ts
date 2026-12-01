import {
  externalAgentConnectorService,
  metaBusinessAgentService,
  withBlockedOwnerGuard,
} from "@chatbotx.io/business"
import type { JobExternalAgentConnectorCleanup } from "@chatbotx.io/worker-config"
import { metaBusinessAgentGateway } from "../../lib/meta-business-agent-gateway"

/**
 * `externalAgentConnectorCleanup` job: finishes a revoke or clears a connect
 * abandoned mid-way (see `metaBusinessAgentService.cleanupStoreConnector`). A
 * missing row or another attempt is a no-op. A provider error rethrows so
 * BullMQ retries; the default worker's `onFailed` logs the failure with the job
 * id, which carries the connector id (`ext-agent-cleanup-<connectorId>-<revision>`).
 */
export async function cleanupExternalAgentConnector(
  data: JobExternalAgentConnectorCleanup["data"],
): Promise<void> {
  const connector = await externalAgentConnectorService.getById(
    data.connectorId,
  )
  if (!connector) {
    return
  }
  // The job carries no workspace id: resolved from the row. A blocked owner is a
  // bare return, never a throw, so the job neither retries nor dead-letters.
  await withBlockedOwnerGuard(connector.workspaceId, () =>
    metaBusinessAgentService.cleanupStoreConnector({
      ...data,
      gateway: metaBusinessAgentGateway,
    }),
  )
}
