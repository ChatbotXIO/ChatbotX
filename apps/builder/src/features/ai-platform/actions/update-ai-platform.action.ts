"use server"

import { zodBigintAsString } from "@chatbotx.io/utils"
import {
  requireMemberPermission,
  workspaceActionClient,
} from "@/lib/safe-action"
import { runAiPlatformAction } from "../lib/ai-platform-errors"
import { setAiPlatformEnabledFor } from "../lib/workspace-status"
import { updateAiPlatformPublicRequest } from "../schema/public"

/**
 * Turns the AI Platform on or off for a workspace (the Integrations card).
 * Owners and super-admin members only; refused once the trial has expired.
 * Calls the same function as `PATCH /v1/ai-platform`. Bound as
 * `.bind(null, workspaceId)`.
 */
export const updateAiPlatformAction = workspaceActionClient
  .use(requireMemberPermission("superAdmin"))
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(updateAiPlatformPublicRequest)
  .action(async ({ ctx, parsedInput }) => {
    await runAiPlatformAction(() =>
      setAiPlatformEnabledFor({
        workspaceId: ctx.workspaceId,
        enabled: parsedInput.enabled,
      }),
    )
  })
