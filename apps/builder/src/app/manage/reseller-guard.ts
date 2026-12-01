import {
  hasOwnCredentialAccess,
  tenantService,
  userQuotaService,
  userService,
} from "@chatbotx.io/business"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import { notFound } from "next/navigation"
import { cache } from "react"
import { getCurrentUser } from "@/lib/auth/utils"

export const getManageAccess = cache(async () => {
  const user = await getCurrentUser()
  if (!user) {
    return {
      user,
      tenant: undefined,
      quota: undefined,
      canManageCredentials: false,
      canManageReseller: false,
    }
  }

  const [tenant, quota] = await Promise.all([
    tenantService.findByOwner(user.id),
    userQuotaService.getForUser(user.id),
  ])
  return {
    user,
    tenant,
    quota,
    canManageCredentials: hasOwnCredentialAccess(tenant, quota),
    canManageReseller: tenant?.status === "active",
  }
})

/**
 * Whether the user belongs to a reseller's tenant rather than owning one. Kept
 * out of `getManageAccess` so only the AI providers nav and page pay for the
 * extra user read: the session user never carries `tenantId` (see
 * `SessionUser`).
 */
export const isSubAccountUser = cache(async (userId: string) => {
  const owner = await userService.findById(userId)
  return (owner?.tenantId ?? ROOT_TENANT_ID) !== ROOT_TENANT_ID
})

export async function requireActiveReseller(): Promise<void> {
  const { canManageReseller } = await getManageAccess()
  if (!canManageReseller) {
    notFound()
  }
}
