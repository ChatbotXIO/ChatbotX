"use server"

import { mcpOAuthService } from "@chatbotx.io/business"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { workspaceActionClientAllowExpired } from "@/lib/safe-action"
import { setMcpConnectorDeletesRequest } from "../schema/action"

/**
 * Turns "Allow Claude to delete data" on or off. Admin-only: the service
 * rejects members and support sessions. Deliberately not a public API
 * procedure (AGENTS.md invariant 23 exemption): a workspace token must never
 * grant itself delete rights.
 */
export const setMcpConnectorDeletesAction = workspaceActionClientAllowExpired
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(setMcpConnectorDeletesRequest)
  .action(async ({ ctx, parsedInput, bindArgsParsedInputs: [workspaceId] }) => {
    await mcpOAuthService.setConnectorDeletesAllowed({
      user: ctx.user,
      workspaceId,
      allowed: parsedInput.allowed,
    })
  })
