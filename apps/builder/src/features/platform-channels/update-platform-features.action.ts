"use server"

import { tenantService } from "@chatbotx.io/business"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import type { UserModel } from "@chatbotx.io/database/types"
import {
  platformAdminActionClient,
  superAdminActionClient,
} from "@/lib/safe-action"
import {
  type UpdatePlatformFeaturesSchema,
  updatePlatformFeaturesSchema,
} from "./schema"

/** Reseller-scoped: hides features for the caller's own tenant only (id derived from `ctx.user.id`, never from input). */
export const updatePlatformFeaturesAction = platformAdminActionClient
  .inputSchema(updatePlatformFeaturesSchema)
  .action(
    async ({
      ctx,
      parsedInput,
    }: {
      ctx: { user: UserModel }
      parsedInput: UpdatePlatformFeaturesSchema
    }) => {
      await tenantService.upsertByOwner(ctx.user.id, parsedInput)
    },
  )

/** Platform-scoped: hides features for every tenant (the operator's ceiling). */
export const updateRootPlatformFeaturesAction = superAdminActionClient
  .inputSchema(updatePlatformFeaturesSchema)
  .action(
    async ({ parsedInput }: { parsedInput: UpdatePlatformFeaturesSchema }) => {
      await tenantService.upsertById(ROOT_TENANT_ID, parsedInput)
    },
  )
