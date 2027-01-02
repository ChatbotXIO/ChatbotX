"use server"

import { aiProviders } from "@chatbotx.io/ai"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { assertCanReadCallArtifactOrThrow } from "@/features/integration-whatsapp/calling/actions/assert-call-access"
import { workspaceActionClient } from "@/lib/safe-action"
import { generateCallSummaryForCall } from "../../whatsapp-calls/lib/generate-call-summary"

const generateCallAiSummarySchema = z.object({
  whatsappCallId: zodBigintAsString(),
  provider: aiProviders.optional(),
  useWorkspaceSettings: z.boolean().optional(),
})

/**
 * Loads the transcript, generates a summary via the chosen AI provider, and
 * persists it (`attachSummary` decides first-write vs. Regenerate-overwrite
 * from the row's current state), enriching the finalize activity message so
 * any open card/sheet flips `hasSummary` in realtime. Throws on an empty
 * transcript — the UI disables the trigger, but the server re-validates.
 */
export const generateCallAiSummaryAction = workspaceActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(generateCallAiSummarySchema)
  .action(async ({ bindArgsParsedInputs: [workspaceId], ctx, parsedInput }) => {
    const { whatsappCallId, provider, useWorkspaceSettings } = parsedInput

    await assertCanReadCallArtifactOrThrow({
      workspaceId,
      whatsappCallId,
      member: {
        userId: ctx.user.id,
        permissions: ctx.workspaceMemberPermissions,
      },
    })

    const aiSummary = await generateCallSummaryForCall({
      workspaceId,
      callId: whatsappCallId,
      provider,
      useWorkspaceSettings,
    })

    return { aiSummary }
  })
