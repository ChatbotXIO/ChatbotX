"use server"

import { workspaceService } from "@chatbotx.io/business"
import { integrationTypes } from "@chatbotx.io/database/partials"
import { z } from "zod"
import {
  type WorkspaceIdRequestParams,
  workspaceIdrequestParams,
} from "@/features/common/schema"
import { requireWorkspaceTokenSuperAdmin } from "@/features/workspaces/lib/require-workspace-token-super-admin"
import { workspaceActionClient } from "@/lib/safe-action"
import { issueConnectLink } from "../lib/issue-connect-link"

const createConnectLinkActionRequest = z.object({
  provider: integrationTypes,
  reconnectConnectionId: z.string().optional(),
  expiresInDays: z.number().int().min(1).max(30),
})

/**
 * Settings → Channels entry point. A link lets a stranger attach an account to
 * this workspace, so it needs the same super-admin gate as minting a token.
 */
export const createConnectLinkAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(createConnectLinkActionRequest)
  .action(
    async ({
      ctx,
      bindArgsParsedInputs: [workspaceId],
      parsedInput,
    }: {
      ctx: { user: { id: string } }
      bindArgsParsedInputs: WorkspaceIdRequestParams
      parsedInput: z.infer<typeof createConnectLinkActionRequest>
    }) => {
      await requireWorkspaceTokenSuperAdmin(workspaceId)
      const workspace = await workspaceService.findById({ id: workspaceId })
      const created = await issueConnectLink({
        workspace,
        provider: parsedInput.provider,
        reconnectConnectionId: parsedInput.reconnectConnectionId,
        expiresInDays: parsedInput.expiresInDays,
        issuer: {
          issuerUserId: ctx.user.id,
          issuerTokenId: null,
          issuerCredentialId: null,
        },
      })
      // The URL is the credential: returned once, never stored in plaintext.
      return { url: created.url, expiresAt: created.expiresAt }
    },
  )
