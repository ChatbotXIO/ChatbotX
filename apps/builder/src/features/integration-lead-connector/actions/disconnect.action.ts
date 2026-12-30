"use server"

import { auditService } from "@chatbotx.io/business/audit"
import { connectionService } from "@chatbotx.io/connections"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceActionClientAllowExpired } from "@/lib/safe-action"
import { resolveLeadConnectorName } from "@/lib/workspace/resolve-lead-connector-name"
import { requireLeadConnectorConnection } from "../lib/require-connection"

// Allowed after trial expiry (AGENTS.md invariant 14).
export const disconnectLeadConnectorAction = workspaceActionClientAllowExpired
  .bindArgsSchemas(workspaceIdrequestParams)
  .action(async ({ bindArgsParsedInputs: [workspaceId] }) => {
    await assertWorkspaceSuperAdmin(workspaceId)
    const connection = await requireLeadConnectorConnection(workspaceId)
    // A disconnect always succeeds locally; `lastError` is what the provider
    // refused. The text is internal and never leaves the server.
    const { lastError } = await connectionService.disconnect({
      workspaceId,
      connectionId: connection.id,
    })

    const name = await resolveLeadConnectorName(workspaceId)
    await auditService.record({
      workspaceId,
      action: "disconnect",
      detail: `disconnected the ${name} integration`,
    })

    // Not proof the app is still there: a removal fails for a dead token too,
    // as after the customer removed the app themselves.
    return { removalUnconfirmed: Boolean(lastError) }
  })
