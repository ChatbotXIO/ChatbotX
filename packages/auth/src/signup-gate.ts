import { invitationService } from "@chatbotx.io/business/invitation"
import { tenantService } from "@chatbotx.io/business/tenant"
import {
  isTenantSignupPlanReady,
  reserveSubAccountSlot,
} from "@chatbotx.io/business/user-quota"
import type { BetterAuthOptions } from "better-auth"
import { APIError } from "better-auth/api"
import { isSignUpDisabled } from "./keys"
import { getTenantId, isProvisionedByOwner } from "./tenant-context"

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
export const SUB_ACCOUNTS_LIMIT_CODE = "sub_accounts_limit_reached"

/**
 * A reseller domain may not create users until its owner has published a
 * default plan. This covers email and OAuth sign-up; the provisioning action
 * (`provisioning.ts`) runs the same `isTenantSignupPlanReady` check itself so it
 * can fail with its own error code.
 */
export const isTenantDefaultPlanConfigured = (): Promise<boolean> =>
  isTenantSignupPlanReady(getTenantId())

/** Atomically reserve one end-customer slot from the reseller owner's pool. */
export const consumeSubAccountSlot = async (): Promise<void> => {
  const result = await reserveSubAccountSlot(getTenantId())
  if (result.ok) {
    return
  }
  throw new APIError("FORBIDDEN", {
    message:
      result.reason === "noOwner"
        ? NO_DEFAULT_PLAN_CODE
        : SUB_ACCOUNTS_LIMIT_CODE,
  })
}

/**
 * `true` when sign-up may proceed. An account created by the tenant owner is not
 * a self sign-up and always passes. Otherwise a tenant that disabled sign-up
 * blocks everyone, invitations included; else the env lockdown is off, or a live
 * invitation cookie is present.
 */
export const isSignUpAllowed = async (
  context: SignUpGateContext | null,
): Promise<boolean> => {
  if (isProvisionedByOwner()) {
    return true
  }

  if (await tenantService.isSignUpDisabled(getTenantId())) {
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
