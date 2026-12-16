"use server"

import { integrationGoogleAdsService } from "@chatbotx.io/business"
import { connectionService } from "@chatbotx.io/connections"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { googleAdsActionClientAllowExpired } from "../lib/action-clients"
import { googleAdsException } from "../lib/google-ads-exception"

// Allowed after trial expiry (AGENTS.md invariant 14): disconnecting must stay
// available when the workspace is read/delete-only.
export const disconnectGoogleAdsAction = googleAdsActionClientAllowExpired
  .bindArgsSchemas(workspaceIdrequestParams)
  .action(async ({ bindArgsParsedInputs: [workspaceId] }) => {
    const setup = await integrationGoogleAdsService.getSetup(workspaceId)
    if (!setup?.connection) {
      throw await googleAdsException("notConnected", 404)
    }
    await connectionService.disconnect({
      connectionId: setup.connection.id,
      workspaceId,
    })
  })
