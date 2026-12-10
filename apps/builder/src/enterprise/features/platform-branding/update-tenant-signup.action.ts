"use server"

import { assertEnterpriseFeatures, tenantService } from "@chatbotx.io/business"
import { notFoundException } from "@chatbotx.io/business/errors"
import type { UserModel } from "@chatbotx.io/database/types"
import { z } from "zod"
import { platformAdminActionClient } from "@/lib/safe-action"

const updateTenantSignupSchema = z.object({ signupDisabled: z.boolean() })

/**
 * Reseller-only switch for self-service sign-up on their own tenant. Kept apart
 * from the branding schema so the root tenant's `/admin/branding` never exposes it.
 */
export const updateTenantSignupAction = platformAdminActionClient
  .inputSchema(updateTenantSignupSchema)
  .action(
    async ({
      ctx,
      parsedInput,
    }: {
      ctx: { user: UserModel }
      parsedInput: z.infer<typeof updateTenantSignupSchema>
    }) => {
      await assertEnterpriseFeatures()
      const tenantId = await tenantService.upsertByOwner(ctx.user.id, {
        signupDisabled: parsedInput.signupDisabled,
      })
      if (!tenantId) {
        throw notFoundException("Tenant not found")
      }
    },
  )
