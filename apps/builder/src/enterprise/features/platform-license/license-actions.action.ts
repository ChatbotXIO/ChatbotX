"use server"

import { isEnterprise } from "@chatbotx.io/business"
import { licenseAdminService } from "@chatbotx.io/business/license/deployment"
import {
  activationCodeSchema,
  LICENSE_ACTIVATE_MAX_CODES,
} from "@chatbotx.io/business/license/schema"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { superAdminActionClient } from "@/lib/safe-action"

const enterpriseAdminAction = superAdminActionClient.use(({ next }) => {
  if (!isEnterprise()) {
    throw new Error("Unauthorized")
  }
  return next()
})

/** "Check for license update": runs the hourly refresh now. */
export const checkLicenseUpdateAction = enterpriseAdminAction.action(
  async () => {
    const outcome = await licenseAdminService.checkForUpdate()
    revalidatePath("/admin/license")
    return outcome
  },
)

export const pasteLicenseTokenAction = enterpriseAdminAction
  .inputSchema(z.object({ token: z.string().trim().min(1).max(20_000) }))
  .action(async ({ parsedInput }) => {
    const result = await licenseAdminService.pasteToken(parsedInput.token)
    revalidatePath("/admin/license")
    return result
  })

/** Offline true-up: the usage file handed to the vendor at renewal. */
export const exportLicenseUsageAction = enterpriseAdminAction.action(async () =>
  licenseAdminService.exportUsage(),
)

/** "Redeem code": the vendor applies it and returns the license's new token. */
export const redeemLicenseCodeAction = enterpriseAdminAction
  .inputSchema(z.object({ code: z.string().trim().min(4).max(128) }))
  .action(async ({ parsedInput }) => {
    const result = await licenseAdminService.redeemCode(parsedInput.code)
    revalidatePath("/admin/license")
    return result
  })

/** "Activate with code": licenses a deployment that has none. */
export const activateLicenseWithCodeAction = enterpriseAdminAction
  .inputSchema(
    z.object({
      codes: z
        .array(activationCodeSchema)
        .min(1)
        .max(LICENSE_ACTIVATE_MAX_CODES),
    }),
  )
  .action(async ({ parsedInput, ctx }) => {
    // Codes are case-insensitive and the vendor refuses a repeated one.
    const codes = [
      ...new Map(
        parsedInput.codes.map((code) => [code.toLowerCase(), code]),
      ).values(),
    ]
    const result = await licenseAdminService.activateWithCode({
      codes,
      customerEmail: ctx.user.email,
      customerName: (ctx.user.name?.trim() || ctx.user.email).slice(0, 200),
    })
    // The admin layout's license notices change too.
    revalidatePath("/admin", "layout")
    return result
  })

/** "Buy more": the capacity packs the vendor sells for this license. */
export const listLicensePacksAction = enterpriseAdminAction.action(async () =>
  licenseAdminService.listPacks(),
)

/** "Buy more": a hosted checkout URL for one pack, returning to this page. */
export const startLicenseTopUpAction = enterpriseAdminAction
  .inputSchema(
    z.object({ packId: z.string().min(1), returnUrl: z.url().max(2000) }),
  )
  .action(async ({ parsedInput }) =>
    licenseAdminService.startTopUp(parsedInput),
  )
