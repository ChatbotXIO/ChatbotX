import { integrationSeedanceService } from "@chatbotx.io/business"
import type { IntegrationSeedanceResource } from "../schema/resource"

/** Whether Seedance is connected. The API key never leaves the server. */
export const findIntegrationSeedance = async ({
  workspaceId,
}: {
  workspaceId: string
}): Promise<IntegrationSeedanceResource> => ({
  connected: Boolean(
    await integrationSeedanceService.findByWorkspaceId(workspaceId),
  ),
})
