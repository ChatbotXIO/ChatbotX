"use server"

import { isEnterprise } from "@chatbotx.io/business"
import { licenseAdminService } from "@chatbotx.io/business/license/deployment"
import { revalidatePath } from "next/cache"
import { z } from "zod"
import { superAdminActionClient } from "@/lib/safe-action"

const assertEnterpriseEdition = () => {
  if (!isEnterprise()) {
    throw new Error("Unauthorized")
  }
}

/** "Check for license update": runs the hourly refresh now. */
export const checkLicenseUpdateAction = superAdminActionClient.action(
  async () => {
    assertEnterpriseEdition()
    const outcome = await licenseAdminService.checkForUpdate()
    revalidatePath("/admin/license")
    return outcome
  },
)

export const pasteLicenseTokenAction = superAdminActionClient
  .inputSchema(z.object({ token: z.string().trim().min(1).max(20_000) }))
  .action(async ({ parsedInput }) => {
    assertEnterpriseEdition()
    const result = await licenseAdminService.pasteToken(parsedInput.token)
    revalidatePath("/admin/license")
    return result
  })

/** Offline true-up: the usage file handed to the vendor at renewal. */
export const exportLicenseUsageAction = superAdminActionClient.action(
  async () => {
    assertEnterpriseEdition()
    return licenseAdminService.exportUsage()
  },
)

/** "Redeem code": the vendor applies it and returns the license's new token. */
export const redeemLicenseCodeAction = superAdminActionClient
  .inputSchema(z.object({ code: z.string().trim().min(4).max(128) }))
  .action(async ({ parsedInput }) => {
    assertEnterpriseEdition()
    const result = await licenseAdminService.redeemCode(parsedInput.code)
    revalidatePath("/admin/license")
    return result
  })

/** "Buy more": the capacity packs the vendor sells for this license. */
export const listLicensePacksAction = superAdminActionClient.action(
  async () => {
    assertEnterpriseEdition()
    return licenseAdminService.listPacks()
  },
)

/** "Buy more": a hosted checkout URL for one pack, returning to this page. */
export const startLicenseTopUpAction = superAdminActionClient
  .inputSchema(
    z.object({ packId: z.string().min(1), returnUrl: z.url().max(2000) }),
  )
  .action(async ({ parsedInput }) => {
    assertEnterpriseEdition()
    return licenseAdminService.startTopUp(parsedInput)
  })
