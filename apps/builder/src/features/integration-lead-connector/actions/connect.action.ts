"use server"

import { workspaceIdrequestParams } from "@/features/common/schema"
import { startConnect } from "@/features/connections/lib/connect-flow"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceActionClient } from "@/lib/safe-action"
import {
  openSignInPage,
  prepareLeadConnectorSignIn,
} from "../lib/prepare-sign-in"

export const connectLeadConnectorAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .action(async ({ ctx }) => {
    await assertWorkspaceSuperAdmin(ctx.workspace.id)
    const signIn = await prepareLeadConnectorSignIn({
      workspace: ctx.workspace,
      userId: ctx.user.id,
    })
    const started = await startConnect({
      ...signIn,
      provider: "leadConnector",
      config: undefined,
    })
    return await openSignInPage(signIn.workspaceId, started)
  })
