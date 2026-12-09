import { invitationService } from "@chatbotx.io/business/invitation"
import { quotaEnforcementService } from "@chatbotx.io/business/quota-enforcement"
import { tenantService } from "@chatbotx.io/business/tenant"
import { distributedStore } from "@chatbotx.io/redis"
import type { BetterAuthOptions } from "better-auth"
import { APIError } from "better-auth/api"
import { isSignUpDisabled } from "./keys"
import { getTenantId } from "./tenant-context"

type UserCreateBeforeHook = NonNullable<
  NonNullable<
    NonNullable<
      NonNullable<BetterAuthOptions["databaseHooks"]>["user"]
    >["create"]
  >["before"]
>

export type SignUpGateContext = NonNullable<Parameters<UserCreateBeforeHook>[1]>

/** httpOnly, 10 min, path `/`, sameSite lax, secure in production. */
export const INVITATION_COOKIE_NAME = "chatbotx_invitation"
export const INVITATION_COOKIE_MAX_AGE_SECONDS = 10 * 60

/** The OAuth callback error code for a signup rejected by the lockdown. */
export const SIGNUP_DISABLED_CODE = "signup_disabled"
export const NO_DEFAULT_PLAN_CODE = "no_default_plan"

const resellerDefaultPlanKey = (tenantId: string) =>
  `entitlements:default-plan:${tenantId}`

/**
 * A reseller domain may not create users until its owner has published a
 * default plan. This covers email and OAuth sign-up; the portal's provisioning
 * action keeps its own explicit check for a better user-facing error.
 */
export const isTenantDefaultPlanConfigured = async (): Promise<boolean> => {
  const tenantId = getTenantId()
  if (tenantId === "1") {
    return true
  }
  try {
    return (
      (await distributedStore.get(resellerDefaultPlanKey(tenantId))) !== null
    )
  } catch {
    return false
  }
}

/** Atomically reserve one end-customer slot from the reseller owner's pool. */
export const consumeSubAccountSlot = async (): Promise<void> => {
  const tenantId = getTenantId()
  if (tenantId === "1") {
    return
  }
  const tenant = await tenantService.findById(tenantId)
  if (!tenant?.ownerId) {
    throw new APIError("FORBIDDEN", { message: NO_DEFAULT_PLAN_CODE })
  }
  const result = await quotaEnforcementService.tryConsume({
    userId: tenant.ownerId,
    metric: "subAccounts",
  })
  if (!result.ok) {
    throw new APIError("FORBIDDEN", { message: "sub_accounts_limit_reached" })
  }
}

/** Release the slot when a tenant user is deleted. */
export const releaseSubAccountSlot = async (
  user: Record<string, unknown>,
): Promise<void> => {
  const tenantId =
    typeof user.tenantId === "string" ? user.tenantId : getTenantId()
  if (tenantId === "1") {
    return
  }
  const tenant = await tenantService.findById(tenantId)
  if (!tenant?.ownerId) {
    return
  }
  await quotaEnforcementService.release({
    userId: tenant.ownerId,
    metric: "subAccounts",
  })
}

/** `true` when sign-up may proceed: lockdown off, or a live invitation cookie. */
export const isSignUpAllowed = async (
  context: SignUpGateContext | null,
): Promise<boolean> => {
  if (!(await isTenantDefaultPlanConfigured())) {
    return false
  }
  if (!isSignUpDisabled()) {
    return true
  }

  const code = context?.getCookie(INVITATION_COOKIE_NAME)
  if (!code) {
    return false
  }

  return Boolean(
    await invitationService.findActiveByCode(code, { tenantId: getTenantId() }),
  )
}
