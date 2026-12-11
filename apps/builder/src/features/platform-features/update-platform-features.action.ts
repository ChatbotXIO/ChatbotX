"use server"

import { tenantService } from "@chatbotx.io/business"
import {
  type PlatformFeatures,
  platformFeaturesSchema,
} from "@chatbotx.io/database/partials"
import { superAdminActionClient } from "@/lib/safe-action"

/**
 * Platform-scoped: turns a feature that awaits a provider's approval on or
 * off for every workspace. Super admin only — platform administration is
 * exempt from the public API rule (invariant 23).
 */
export const updatePlatformFeaturesAction = superAdminActionClient
  .inputSchema(platformFeaturesSchema)
  .action(async ({ parsedInput }: { parsedInput: PlatformFeatures }) => {
    await tenantService.updatePlatformFeatures(parsedInput)
  })
