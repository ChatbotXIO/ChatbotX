import {
  type TenantOwnBranding,
  tenantService,
} from "@chatbotx.io/business/tenant"
import { userService } from "@chatbotx.io/business/user"
import type { AuthContext } from "better-auth"
import { getBuilderOrigin, isMobileSharedAppEnabled } from "./keys"
import { hashExchangeCode } from "./mobile-exchange-code"

/**
 * Every sign-in costs at least this many password hashes, so the response time
 * does not tell whether an email has an account, or in a few whitelabels.
 */
const MIN_PASSWORD_CHECKS = 3

type DiscoverContext = Pick<
  AuthContext,
  "internalAdapter" | "options" | "password"
>

/** A whitelabel the user may sign in to, as the app shows it. */
export type MobileDiscoverAccount = TenantOwnBranding & {
  domain: string
  /** Where the app sends every later request. */
  origin: string
}

/** What the sign-in proved. A discover code is refused once it no longer holds. */
export type DiscoverProof = {
  tenantId: string
  /** Digest of the stored password hash the password was checked against. */
  credentialDigest: string
}

type WhitelabelMatch = {
  userId: string
  emailVerified: boolean
  proof: DiscoverProof
  account: MobileDiscoverAccount
}

type DiscoverResult =
  /** Unknown email, wrong password, suspended whitelabel or a plain platform account. */
  | { kind: "invalid" }
  /** The password is right, but no matching account has a verified email. */
  | { kind: "unverified" }
  | { kind: "matched"; matches: WhitelabelMatch[] }

/**
 * Only on the platform host (`x-domain` is set by the builder proxy): on a
 * reseller domain the answer would name other resellers' whitelabels.
 */
export const isMobileDiscoverAvailable = (
  headers: Headers | undefined,
): boolean =>
  isMobileSharedAppEnabled() &&
  headers?.get("x-domain")?.toLowerCase() ===
    new URL(getBuilderOrigin()).hostname

/** Digest of the credential the password matches, or `null`. Always one hash. */
const matchCredential = async (
  context: DiscoverContext,
  userId: string,
  password: string,
): Promise<string | null> => {
  const credential = await context.internalAdapter.findCredentialAccount(userId)
  if (!credential?.password) {
    await context.password.hash(password)
    return null
  }
  const matches = await context.password.verify({
    hash: credential.password,
    password,
  })
  return matches ? await hashExchangeCode(credential.password) : null
}

/**
 * Whether a discover code may still be redeemed: the password is the one that
 * was checked, and the account can still sign in to that whitelabel (tenant and
 * domain active, no pending deletion).
 */
export const isDiscoverProofValid = async (
  context: DiscoverContext,
  user: { id: string; email: string },
  proof: DiscoverProof,
): Promise<boolean> => {
  const credential = await context.internalAdapter.findCredentialAccount(
    user.id,
  )
  if (
    !credential?.password ||
    (await hashExchangeCode(credential.password)) !== proof.credentialDigest
  ) {
    return false
  }
  const accounts = await userService.listWhitelabelAccountsByEmail(user.email)
  return accounts.some(
    (account) =>
      account.userId === user.id && account.tenantId === proof.tenantId,
  )
}

/**
 * The one sign-in path that reads accounts across tenants. It returns only the
 * whitelabels whose password matches, and checks every candidate rather than
 * stopping at the first match.
 */
export const discoverWhitelabels = async (
  context: DiscoverContext,
  input: { email: string; password: string },
): Promise<DiscoverResult> => {
  const candidates = await userService.listWhitelabelAccountsByEmail(
    input.email,
  )
  const matching: ((typeof candidates)[number] & {
    credentialDigest: string
  })[] = []
  // One at a time: each hash takes tens of MB.
  for (const candidate of candidates) {
    const credentialDigest = await matchCredential(
      context,
      candidate.userId,
      input.password,
    )
    if (credentialDigest) {
      matching.push({ ...candidate, credentialDigest })
    }
  }
  for (let done = candidates.length; done < MIN_PASSWORD_CHECKS; done++) {
    await context.password.hash(input.password)
  }
  if (matching.length === 0) {
    return { kind: "invalid" }
  }

  const allowed = context.options.emailAndPassword?.requireEmailVerification
    ? matching.filter((candidate) => candidate.emailVerified)
    : matching
  if (allowed.length === 0) {
    return { kind: "unverified" }
  }

  const matches = await Promise.all(
    allowed.map(
      async ({
        userId,
        emailVerified,
        tenantId,
        domain,
        credentialDigest,
      }) => ({
        userId,
        emailVerified,
        proof: { tenantId, credentialDigest },
        account: {
          domain,
          origin: `https://${domain}`,
          ...(await tenantService.findOwnBranding({ tenantId, domain })),
        },
      }),
    ),
  )
  return { kind: "matched", matches }
}
