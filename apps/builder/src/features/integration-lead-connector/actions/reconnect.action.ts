"use server"

import { workspaceIdrequestParams } from "@/features/common/schema"
import { startReconnect } from "@/features/connections/lib/connect-flow"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceActionClient } from "@/lib/safe-action"
import {
  openSignInPage,
  prepareLeadConnectorSignIn,
} from "../lib/prepare-sign-in"
import { requireLeadConnectorConnection } from "../lib/require-connection"

export const reconnectLeadConnectorAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .action(async ({ ctx }) => {
    await assertWorkspaceSuperAdmin(ctx.workspace.id)
    const connection = await requireLeadConnectorConnection(ctx.workspace.id)
    const signIn = await prepareLeadConnectorSignIn({
      workspace: ctx.workspace,
      userId: ctx.user.id,
    })
    const started = await startReconnect({ ...signIn, connection })
    return await openSignInPage(signIn.workspaceId, started)
  })
