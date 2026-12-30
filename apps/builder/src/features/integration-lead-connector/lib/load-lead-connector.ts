import "server-only"

import {
  connectionStateService,
  platformCredentialService,
  workspaceService,
} from "@chatbotx.io/business"
import type { ConnectionStatus } from "@chatbotx.io/database/partials"
import { cache } from "react"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"

/** Every status but `disconnected`: the workspace still has an account to show or let go of. */
const LINKED_STATUSES = [
  "connected",
  "degraded",
  "needs_reauth",
  "paused",
] as const satisfies ConnectionStatus[]

export type LeadConnectorLinkedStatus = (typeof LINKED_STATUSES)[number]

/** The workspace's LeadConnector connection, if it has one (at most one). */
export const findLeadConnectorConnection = cache(
  async (workspaceId: string) => {
    const { data } = await connectionStateService.list({
      workspaceId,
      provider: "leadConnector",
      status: [...LINKED_STATUSES],
      perPage: 1,
    })
    return data[0]
  },
)

/** Whether there are app keys to sign in with for this workspace. */
export const isLeadConnectorConfigured = cache(async (workspaceId: string) => {
  const workspace = await workspaceService.findById({ id: workspaceId })
  const credential = await platformCredentialService.resolveForOwner({
    ownerId: await resolveOwnerForWorkspace(workspace),
    type: "leadConnector",
  })
  return Boolean(credential)
})
