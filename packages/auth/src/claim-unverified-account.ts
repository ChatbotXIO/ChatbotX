import { accountApiTokenService } from "@chatbotx.io/business/account-api-token"
import { deviceTokenService } from "@chatbotx.io/business/device-token"
import { mobileRefreshTokenService } from "@chatbotx.io/business/mobile-auth"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import { isPlaceholderEmail } from "@chatbotx.io/utils/placeholder-email"
import type { AuthContext, BetterAuthOptions } from "better-auth"
import { env } from "./keys"
import { logger } from "./logger"
import { GENERIC_OAUTH_PROVIDER_ID } from "./oauth-constants"

type AccountCreateBeforeHook = NonNullable<
  NonNullable<
    NonNullable<
      NonNullable<BetterAuthOptions["databaseHooks"]>["account"]
    >["create"]
  >["before"]
>

const CREDENTIAL_PROVIDER = "credential"

/** MCP/OAuth grants: deleting their session only nulls `sessionId`. */
const OAUTH_GRANT_MODELS = [
  "oauthRefreshToken",
  "oauthAccessToken",
  "oauthConsent",
] as const

/**
 * The part of better-auth's context the cleanup needs. Narrow on purpose: the
 * full `AuthContext` of a configured instance is not assignable to the default
 * one (its options type differs).
 */
type AccessContext = {
  adapter: Pick<AuthContext["adapter"], "deleteMany">
  internalAdapter: Pick<
    AuthContext["internalAdapter"],
    "deleteAccount" | "findAccounts" | "findUserById" | "updateUser"
  >
}

type MagicLinkContext = AccessContext & {
  internalAdapter: Pick<
    AuthContext["internalAdapter"],
    "findUserByEmail" | "findVerificationValue"
  >
}

type StoredUser = NonNullable<
  Awaited<ReturnType<AccessContext["internalAdapter"]["findUserById"]>>
>

/**
 * In a reseller's tenant the reseller mints tokens for a sub-account that has
 * not verified yet, and a token does not record who made it, so they are kept.
 */
const isResellerSubAccount = (user: StoredUser): boolean =>
  "tenantId" in user &&
  typeof user.tenantId === "string" &&
  user.tenantId !== ROOT_TENANT_ID

/**
 * Credentials that outlive a session. A mobile access JWT already issued cannot
 * be revoked; it runs out by itself. Workspace API tokens stay.
 */
const revokeStandingCredentials = async (user: StoredUser): Promise<void> => {
  const userId = user.id
  await mobileRefreshTokenService.revokeAllForUser({ userId })
  await deviceTokenService.deleteAllForUser({ userId })
  if (!isResellerSubAccount(user)) {
    await accountApiTokenService.deleteAllForUser({ userId })
  }
}

/**
 * Removes the access gained before anyone proved the mailbox: every session and
 * OAuth grant of the user, the standing credentials and the given account rows.
 * Sessions and grants go first, so a later failure does not leave them alive,
 * and again after the account rows, also when removing one fails, for a sign-in
 * made while they were still there. Standing credentials go before the account
 * rows, so that after their failure a retry still finds those rows, and again
 * after them. Returns the number of revoked sessions.
 *
 * This repo configures no `secondaryStorage`, so database rows are the only
 * session store. `internalAdapter.listSessions` is capped by the core adapter's
 * default findMany limit, so delete by userId on the raw adapter.
 */
const removeUnprovenAccess = async (
  { adapter, internalAdapter }: AccessContext,
  user: StoredUser,
  accounts: { id: string }[],
): Promise<number> => {
  const userId = user.id
  const where = [{ field: "userId", value: userId }]
  const revokeSessions = () => adapter.deleteMany({ model: "session", where })
  const revokeGrants = async () => {
    for (const model of OAUTH_GRANT_MODELS) {
      await adapter.deleteMany({ model, where })
    }
  }
  let revokedSessions = await revokeSessions()
  await revokeGrants()
  await revokeStandingCredentials(user)
  try {
    for (const row of accounts) {
      await internalAdapter.deleteAccount(row.id)
    }
  } catch (error) {
    // A failure in `finally` would replace this error.
    logger.error({ err: error, userId }, "Removing an unproven account failed")
    throw error
  } finally {
    revokedSessions += await revokeSessions()
    await revokeGrants()
  }
  await revokeStandingCredentials(user)
  return revokedSessions
}

/**
 * The cleanup before an account is first verified. A verified user is left
 * untouched and `false` is returned. A removal failure throws, so the caller
 * must not verify the user.
 * `keepPassword` keeps the `credential` account: the password of a normal
 * sign-up, or the one a reset just set.
 */
export const removeAccessBeforeVerification = async (
  context: AccessContext,
  userId: string,
  { keepPassword }: { keepPassword: boolean },
): Promise<boolean> => {
  // Read now: an endpoint's copy of the user can predate a slow step.
  const user = await context.internalAdapter.findUserById(userId)
  if (!user) {
    throw new Error("Cannot verify an unknown user")
  }
  if (user.emailVerified) {
    return false
  }
  const accounts = await context.internalAdapter.findAccounts(userId)
  const unproven = accounts.filter(
    (account) => !keepPassword || account.providerId !== CREDENTIAL_PROVIDER,
  )
  const revokedSessions = await removeUnprovenAccess(context, user, unproven)

  logger.info(
    { userId, removedAccounts: unproven.length, revokedSessions },
    "Removed the access of an account before its first verification",
  )
  return true
}

/**
 * Runs after a password reset. The reset token was mailed, so using it proves
 * the mailbox and verifies the user.
 */
export const verifyEmailAfterPasswordReset = async (
  context: AccessContext,
  userId: string,
): Promise<void> => {
  const unverified = await removeAccessBeforeVerification(context, userId, {
    keepPassword: true,
  })
  if (unverified) {
    await context.internalAdapter.updateUser(userId, { emailVerified: true })
  }
}

/**
 * Runs before `/magic-link/verify`, ahead of better-auth's own
 * `revokeUnprovenAccountAccess`, which only removes accounts and sessions. The
 * token is read, not consumed: the endpoint still has to accept it. An unknown
 * or expired one is left for the endpoint to refuse.
 */
export const removeAccessBeforeMagicLink = async (
  context: MagicLinkContext,
  token: string,
): Promise<void> => {
  const pending = await context.internalAdapter.findVerificationValue(
    `magic-link:${token}`,
  )
  if (!pending || pending.expiresAt < new Date()) {
    return
  }
  const { email } = JSON.parse(pending.value) as { email?: unknown }
  if (typeof email !== "string") {
    return
  }
  const match = await context.internalAdapter.findUserByEmail(email)
  if (!match) {
    return
  }
  await removeAccessBeforeVerification(context, match.user.id, {
    keepPassword: false,
  })
}

/**
 * `createOAuthUser` inserts the user and its first account in the same request,
 * so a user created more than a minute ago with no accounts is a placeholder
 * (for example one whose accounts a concurrent claim just deleted), not a
 * sign-up.
 */
const FRESH_SIGN_UP_WINDOW_MS = 60_000

/** Fails closed: a missing or unparseable `createdAt` is never fresh. */
const isFreshSignUp = (createdAt: unknown): boolean => {
  if (!(typeof createdAt === "string" || createdAt instanceof Date)) {
    return false
  }
  const created = new Date(createdAt).getTime()
  return (
    Number.isFinite(created) && Date.now() - created <= FRESH_SIGN_UP_WINDOW_MS
  )
}

/**
 * Reads the `email_verified` claim from an id token (a JWT string). on the
 * redirect/code flow better-auth received the id_token straight from the
 * provider's token endpoint over TLS (and only decodes it); on the
 * client-supplied id-token sign-in path it verifies the signature. Either way
 * the hook reads the same token better-auth used for the user's profile. This
 * only reads a claim, so it decodes the payload locally. Anything other than an
 * exact `email_verified === true` (missing or malformed token, missing or
 * false claim) is treated as not attested. Apple sometimes sends the claim as
 * the string `"true"`, so only its strategy opts into `acceptStringTrue`.
 */
const isEmailAttestedByIdToken = (
  idToken: unknown,
  { acceptStringTrue = false }: { acceptStringTrue?: boolean } = {},
): boolean => {
  if (typeof idToken !== "string") {
    return false
  }
  try {
    const segment = idToken.split(".")[1]
    if (!segment) {
      return false
    }
    const payload: unknown = JSON.parse(
      Buffer.from(segment, "base64url").toString("utf8"),
    )
    if (typeof payload !== "object" || payload === null) {
      return false
    }
    const claim = (payload as { email_verified?: unknown }).email_verified
    return claim === true || (acceptStringTrue && claim === "true")
  } catch {
    return false
  }
}

type EmailAttestation = (account: { idToken?: unknown }) => boolean

/**
 * How each provider proves the person owns the mailbox. A provider missing
 * here cannot claim an unverified placeholder.
 * - google: the id_token carries `email_verified`; only `true` counts.
 * - apple: the id_token carries `email_verified`, either `true` or the string
 *   `"true"` (also for private relay addresses).
 * - facebook: better-auth's Facebook provider reads `profile.email_verified ??
 *   false`, and the default Graph request (`id,name,email,picture`) carries no
 *   verification field (the id-token / Limited Login path reads the `email`
 *   claim from the JWT), so such users are marked unverified. This strategy
 *   relies on the accepted policy that Facebook only exposes an email the
 *   account has confirmed, whichever path supplied it.
 * - oidc: the id_token carries `email_verified`, unless the operator explicitly
 *   enables AUTH_OAUTH_TRUST_EMAIL for an IdP that attests email ownership
 *   outside that claim.
 */
const EMAIL_ATTESTATION_BY_PROVIDER: Record<string, EmailAttestation> = {
  google: (account) => isEmailAttestedByIdToken(account.idToken),
  apple: (account) =>
    isEmailAttestedByIdToken(account.idToken, { acceptStringTrue: true }),
  facebook: () => true,
  [GENERIC_OAUTH_PROVIDER_ID]: (account) =>
    env.AUTH_OAUTH_TRUST_EMAIL || isEmailAttestedByIdToken(account.idToken),
}

/**
 * Providers whose attestation may mark the user `emailVerified`. Facebook is
 * excluded on purpose: its attestation is a policy assumption, not a signed
 * claim, and a verified user lets every other trusted provider link in with no
 * claim and no session revocation.
 */
const PROMOTES_TO_VERIFIED = new Set([
  "google",
  "apple",
  GENERIC_OAUTH_PROVIDER_ID,
])

/**
 * Runs BEFORE better-auth inserts a social `Account` row. It must be a before
 * hook: better-auth defers `account.create.after` hooks until the HTTP handler
 * has returned, by which point `link-account.mjs` has already marked the user
 * verified (so an after hook sees no placeholder) and a throw there would land
 * after the row committed. A before hook runs synchronously inside
 * `createWithHooks`, ahead of the insert, and a throw propagates to
 * `unable_to_link_account`.
 *
 * With `requireLocalEmailVerified: false` a trusted provider may link into an
 * unverified local user (a placeholder that never proved the mailbox), but only
 * a provider with an entry in `EMAIL_ATTESTATION_BY_PROVIDER` whose attestation
 * passes may claim it: Google through the id token's `email_verified: true`
 * (the hook only reads the claim), Apple the same way (`true` or `"true"`),
 * Facebook under the accepted policy that it
 * only exposes an email the Facebook account has confirmed (better-auth itself
 * marks such a user unverified). The attesting sign-in is the first
 * proof of ownership, so every earlier login method (password or social) and
 * every session on that placeholder is untrusted and removed before the link —
 * otherwise a pre-registered login would keep working once the real owner's
 * sign-in marks the user verified. MCP/OAuth grants are removed with them, so
 * connected clients have to be authorized again.
 *
 * After a Facebook claim the user still has `emailVerified: false` (only Google,
 * Apple and the generic OIDC provider promote a user to verified), so a later Google
 * sign-in with a verified claim will claim the account again and remove the
 * Facebook row and sessions; that is accepted and recovers on the next
 * Facebook sign-in.
 *
 * A user with no accounts that was created within `FRESH_SIGN_UP_WINDOW_MS` is a
 * brand-new OAuth sign-up and is left alone. An older user with no accounts is a
 * placeholder (possibly mid-claim by a concurrent request) and goes through the
 * normal checks: a provider without an attestation strategy is refused, an
 * attesting one still revokes sessions.
 *
 * Fails closed: no endpoint context, a missing user, a provider without an
 * attestation strategy, a failed attestation or a cleanup failure all throw and the
 * link is refused.
 */
export const claimUnverifiedAccountBeforeLink: AccountCreateBeforeHook = async (
  account,
  context,
) => {
  if (account.providerId === CREDENTIAL_PROVIDER) {
    return
  }
  if (!context) {
    throw new Error("Cannot inspect the user without an endpoint context")
  }
  const { internalAdapter } = context.context
  const userId = String(account.userId)
  const user = await internalAdapter.findUserById(userId)
  if (!user) {
    throw new Error("Cannot link an account to an unknown user")
  }
  if (user.emailVerified) {
    return
  }

  const others = await internalAdapter.findAccounts(userId)
  const attest = Object.hasOwn(
    EMAIL_ATTESTATION_BY_PROVIDER,
    account.providerId,
  )
    ? EMAIL_ATTESTATION_BY_PROVIDER[account.providerId]
    : undefined
  const attested = attest?.(account as { idToken?: unknown }) ?? false
  const shouldPromote =
    attested &&
    PROMOTES_TO_VERIFIED.has(account.providerId) &&
    typeof user.email === "string" &&
    !isPlaceholderEmail(user.email)

  if (others.length === 0 && isFreshSignUp(user.createdAt)) {
    if (shouldPromote) {
      await internalAdapter.updateUser(userId, { emailVerified: true })
    }
    return
  }
  if (!attest) {
    throw new Error(
      "Only an email-attesting provider can claim an unverified account",
    )
  }
  if (!attested) {
    throw new Error("The provider did not attest the email address")
  }

  const revokedSessions = await removeUnprovenAccess(
    context.context,
    user,
    others,
  )
  if (shouldPromote) {
    await internalAdapter.updateUser(userId, { emailVerified: true })
  }

  logger.info(
    {
      userId,
      providerId: account.providerId,
      removedAccounts: others.length,
      revokedSessions,
    },
    "Unverified placeholder account claimed by a trusted social sign-in",
  )
}
