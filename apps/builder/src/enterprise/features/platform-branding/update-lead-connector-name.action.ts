"use server"

import { assertEnterpriseFeatures, tenantService } from "@chatbotx.io/business"
import { notFoundException } from "@chatbotx.io/business/errors"
import type { UserModel } from "@chatbotx.io/database/types"
import type { z } from "zod"
import { platformAdminActionClient } from "@/lib/safe-action"
import { updateLeadConnectorNameSchema } from "./schema"

/**
 * Reseller-only name of the LeadConnector integration on their own tenant; blank
 * goes back to the default. The tenant is resolved from the session.
 */
export const updateLeadConnectorNameAction = platformAdminActionClient
  .inputSchema(updateLeadConnectorNameSchema)
  .action(
    async ({
      ctx,
      parsedInput,
    }: {
      ctx: { user: UserModel }
      parsedInput: z.infer<typeof updateLeadConnectorNameSchema>
    }) => {
      await assertEnterpriseFeatures()
      const tenantId = await tenantService.upsertByOwner(ctx.user.id, {
        leadConnectorName: parsedInput.leadConnectorName || null,
      })
      if (!tenantId) {
        throw notFoundException("Tenant not found")
      }
    },
  )
