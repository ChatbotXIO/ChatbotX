"use server"

import { updateOrderMessageTemplates } from "@chatbotx.io/business"
import { orderMessageTemplatesSchema } from "@chatbotx.io/database/partials"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { workspaceActionClient } from "@/lib/safe-action"

/** The same replace `ecommerceSettings.updateOrderMessageTemplates` makes. */
export const updateOrderMessageTemplatesAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(orderMessageTemplatesSchema)
  .action(
    async ({ bindArgsParsedInputs: [workspaceId], parsedInput }) =>
      await updateOrderMessageTemplates(workspaceId, parsedInput),
  )
