"use server"

import {
  getZnsTemplateForInbox,
  listZnsTemplatesForInbox,
} from "@chatbotx.io/business"
import { z } from "zod"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { workspaceActionClient } from "@/lib/safe-action"

const inboxRequest = z.object({ inboxId: z.string().regex(/^\d+$/) })

/** The Official Account's approved ZNS templates (`zaloChannels.listZnsTemplates`). */
export const listZnsTemplatesAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(inboxRequest)
  .action(
    async ({ bindArgsParsedInputs: [workspaceId], parsedInput }) =>
      await listZnsTemplatesForInbox({
        workspaceId,
        inboxId: parsedInput.inboxId,
      }),
  )

/** One ZNS template's parameters (`zaloChannels.getZnsTemplate`). */
export const getZnsTemplateAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(inboxRequest.extend({ templateId: z.string().regex(/^\d+$/) }))
  .action(
    async ({ bindArgsParsedInputs: [workspaceId], parsedInput }) =>
      await getZnsTemplateForInbox({ workspaceId, ...parsedInput }),
  )
