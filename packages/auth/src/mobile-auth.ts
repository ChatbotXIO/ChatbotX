import { mobileRefreshTokenService } from "@chatbotx.io/business/mobile-auth"
import { userService } from "@chatbotx.io/business/user"
import { createId } from "@chatbotx.io/utils"
import type { BetterAuthPlugin } from "better-auth"
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
  isAPIError,
} from "better-auth/api"
import { deleteSessionCookie, setSessionCookie } from "better-auth/cookies"
import {
  handleOAuthUserInfo,
  supportsIdTokenSignIn,
  verifyProviderIdToken,
} from "better-auth/oauth2"
import { signJWT } from "better-auth/plugins/jwt"
import { z } from "zod"
import {
  getBuilderOrigin,
  getMobileApiAudience,
  getMobileAppSchemes,
} from "./keys"
import { logger } from "./logger"
import {
  type DiscoverProof,
  discoverWhitelabels,
  isDiscoverProofValid,
  isMobileDiscoverAvailable,
  type MobileDiscoverAccount,
} from "./mobile-discover"
import {
  createExchangeCode,
  hashExchangeCode,
  verifyPkceChallenge,
} from "./mobile-exchange-code"

export const MOBILE_ACCESS_TOKEN_TTL_SECONDS = 10 * 60
export const MOBILE_EXCHANGE_CODE_TTL_MS = 60 * 1000
/** Longer than a social login's: the user may have to pick a whitelabel first. */
const MOBILE_DISCOVER_CODE_TTL_MS = 5 * 60 * 1000

const MOBILE_CODE_IDENTIFIER_PREFIX = "mobile-auth-code:"
const WEB_HANDOFF_IDENTIFIER_PREFIX = "web-handoff:"
const MOBILE_TOKEN_PATH = "/mobile/token"
const MOBILE_DISCOVER_PATH = "/mobile/discover"
const DEVICE_ID_MAX_LENGTH = 128
const DEVICE_ID_PATTERN = /^[\w.:-]+$/
const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]+$/
// Apple identity tokens are ~1-2 KB; this only bounds hostile input.
const ID_TOKEN_MAX_LENGTH = 8192
const NONCE_MAX_LENGTH = 512
const PERSON_NAME_MAX_LENGTH = 100
/** Social providers whose native id token the `id_token` grant verifies. */
const ID_TOKEN_PROVIDERS = ["apple"] as const
// Same rule better-auth applies to `/sign-in/*`: 3 attempts per 10 seconds per IP.
const SIGN_IN_RATE_LIMIT = { window: 10, max: 3 } as const

const deviceIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(DEVICE_ID_MAX_LENGTH)
  .regex(DEVICE_ID_PATTERN)

const codeChallengeSchema = z.string().length(43).regex(PKCE_CHALLENGE_PATTERN)

const discoverRequestSchema = z.object({
  email: z.string().min(1),
  password: z.string().min(1),
  codeChallenge: codeChallengeSchema,
  deviceId: deviceIdSchema.optional(),
})

const tokenRequestSchema = z.discriminatedUnion("grantType", [
  z.object({
    grantType: z.literal("password"),
    email: z.string().min(1),
    password: z.string().min(1),
    deviceId: deviceIdSchema.optional(),
  }),
  z.object({
    grantType: z.literal("exchange_code"),
    code: z.string().min(1),
    codeVerifier: z
      .string()
      .min(43)
      .max(128)
      .regex(/^[A-Za-z0-9._~-]+$/),
    deviceId: deviceIdSchema.optional(),
  }),
  z.object({
    grantType: z.literal("refresh_token"),
    refreshToken: z.string().min(1),
  }),
  z.object({
    grantType: z.literal("id_token"),
    provider: z.enum(ID_TOKEN_PROVIDERS),
    idToken: z.string().min(1).max(ID_TOKEN_MAX_LENGTH),
    /** Raw nonce; the app sends its SHA-256 to the provider. */
    nonce: z.string().min(1).max(NONCE_MAX_LENGTH),
    /** Apple only sends the name on the first authorization. */
    user: z
      .object({
        name: z
          .object({
            firstName: z.string().max(PERSON_NAME_MAX_LENGTH).optional(),
            lastName: z.string().max(PERSON_NAME_MAX_LENGTH).optional(),
          })
          .optional(),
      })
      .optional(),
    deviceId: deviceIdSchema.optional(),
  }),
])

type IdTokenRequest = Extract<
  z.infer<typeof tokenRequestSchema>,
  { grantType: "id_token" }
>

type ExchangeCodeRecord = {
  userId: string
  deviceId: string | null
  codeChallenge: string
  /** Whether the account was verified when the code was made. */
  emailVerified: boolean
  /** Only on codes of `/mobile/discover`, checked again when redeemed. */
  discover?: DiscoverProof
}

type MobileUser = {
  id: string
  mustChangePassword?: boolean | null
}

type AuthContext = Parameters<typeof signJWT>[0]

export type MobileTokenResponse = {
  tokenType: "Bearer"
  accessToken: string
  /** Seconds until `accessToken` expires. */
  expiresIn: number
  /** Epoch milliseconds at which `accessToken` expires. */
  expiresAt: number
  refreshToken: string
  /** Epoch milliseconds at which `refreshToken` expires. */
  refreshTokenExpiresAt: number
  deviceId: string
  mustChangePassword: boolean
}

type MobileDiscoverResponse = {
  /** `code` is an `exchange_code` to redeem at `origin`. */
  accounts: (MobileDiscoverAccount & { code: string })[]
}

type JwtPluginOptions = { jwt?: Record<string, unknown> }
type IdTokenProvider = NonNullable<
  AuthContext["context"]["socialProviders"]
>[number]
type AccountSubjectInput = Parameters<IdTokenProvider["accountSubject"]>[0]

const unauthorized = (code: string, message: string) =>
  APIError.from("UNAUTHORIZED", { code, message })

const invalidCredentials = () =>
  unauthorized("INVALID_EMAIL_OR_PASSWORD", "Invalid email or password")

const emailNotVerified = () =>
  APIError.from("FORBIDDEN", {
    code: "EMAIL_NOT_VERIFIED",
    message: "Email not verified",
  })

const assertAccountIsActive = async (userId: string): Promise<void> => {
  const user = await userService.findById(userId)
  if (user?.deletionRequestedAt) {
    throw unauthorized(
      "ACCOUNT_DELETION_PENDING",
      "Account deletion is pending",
    )
  }
}

const mintAccessToken = async (
  ctx: AuthContext,
  user: MobileUser,
  deviceId: string,
): Promise<{ token: string; expiresAt: number }> => {
  // Reuse the jwt() plugin instance (same JWKS signing key, same issuer) but
  // override audience and expiry for this one token — the global jwt() options
  // that MCP depends on are never touched.
  const jwtOptions = (ctx.context.getPlugin?.("jwt")?.options ??
    {}) as JwtPluginOptions
  const issuedAt = Math.floor(Date.now() / 1000)
  const expiresAtSeconds = issuedAt + MOBILE_ACCESS_TOKEN_TTL_SECONDS
  const token = await signJWT(ctx, {
    options: {
      ...jwtOptions,
      jwt: {
        ...jwtOptions.jwt,
        issuer: getBuilderOrigin(),
        audience: getMobileApiAudience(),
      },
    },
    payload: {
      sub: user.id,
      iat: issuedAt,
      exp: expiresAtSeconds,
      jti: createId(),
      deviceId,
      mustChangePassword: user.mustChangePassword === true,
    },
  })
  return { token, expiresAt: expiresAtSeconds * 1000 }
}

const buildTokenResponse = async (props: {
  ctx: AuthContext
  user: MobileUser
  deviceId: string
  refreshToken: { token: string; expiresAt: Date }
}): Promise<MobileTokenResponse> => {
  const { ctx, user, deviceId, refreshToken } = props
  const access = await mintAccessToken(ctx, user, deviceId)
  return {
    tokenType: "Bearer",
    accessToken: access.token,
    expiresIn: MOBILE_ACCESS_TOKEN_TTL_SECONDS,
    expiresAt: access.expiresAt,
    refreshToken: refreshToken.token,
    refreshTokenExpiresAt: refreshToken.expiresAt.getTime(),
    deviceId,
    mustChangePassword: user.mustChangePassword === true,
  }
}

const issueTokenResponse = async (props: {
  ctx: AuthContext
  user: MobileUser
  deviceId: string
}): Promise<MobileTokenResponse> => {
  const { ctx, user, deviceId } = props
  await assertAccountIsActive(user.id)
  const refreshToken = await mobileRefreshTokenService.issue({
    userId: user.id,
    deviceId,
  })
  return buildTokenResponse({ ctx, user, deviceId, refreshToken })
}

const setNoStore = (ctx: {
  setHeader: (name: string, value: string) => void
}) => {
  ctx.setHeader("Cache-Control", "no-store")
  ctx.setHeader("Pragma", "no-cache")
}

/** Rejects malformed credentials before any lookup; returns the stored email form. */
const normalizeCredentialEmail = (
  ctx: AuthContext,
  input: { email: string; password: string },
): string => {
  const email = input.email.trim().toLowerCase()
  if (!z.email().safeParse(email).success) {
    throw APIError.from("BAD_REQUEST", {
      code: "INVALID_EMAIL",
      message: "Invalid email",
    })
  }
  if (input.password.length > ctx.context.password.config.maxPasswordLength) {
    throw APIError.from("BAD_REQUEST", {
      code: "PASSWORD_TOO_LONG",
      message: "Password too long",
    })
  }
  return email
}

/**
 * Credential check for the `password` grant. Mirrors `/sign-in/email` minus
 * the session: same lookup (tenant-scoped through the adapter wrapper), same
 * dummy-hash on a miss (constant-ish timing), same email-verification gate.
 */
const authenticateWithPassword = async (
  ctx: Parameters<typeof mintAccessToken>[0],
  input: { email: string; password: string },
): Promise<MobileUser> => {
  const email = normalizeCredentialEmail(ctx, input)

  const record = await ctx.context.internalAdapter.findUserByEmail(email, {
    includeAccounts: true,
  })
  const credential = record?.accounts.find(
    (account) =>
      account.providerId === "credential" &&
      account.accountId === record.user.id,
  )
  if (!(record && credential?.password)) {
    await ctx.context.password.hash(input.password)
    throw invalidCredentials()
  }
  const passwordMatches = await ctx.context.password.verify({
    hash: credential.password,
    password: input.password,
  })
  if (!passwordMatches) {
    throw invalidCredentials()
  }
  if (
    ctx.context.options.emailAndPassword?.requireEmailVerification &&
    !record.user.emailVerified
  ) {
    throw emailNotVerified()
  }
  return record.user
}

const invalidIdToken = (message = "Invalid identity token") =>
  unauthorized("INVALID_ID_TOKEN", message)

/**
 * Credential check for the `id_token` grant: a native app (Sign in with Apple)
 * hands over the provider-signed identity token. Mirrors the id-token branch of
 * better-auth's `signInSocial` and reuses `handleOAuthUserInfo`, so account
 * linking, the signup gate, `claimUnverifiedAccountBeforeLink`, user bootstrap
 * and tenant stamping behave exactly like a web social sign-in. The browser
 * session that call mints is dropped again: the app only holds JWT + refresh.
 */
const authenticateWithIdToken = async (
  ctx: AuthContext,
  input: IdTokenRequest,
): Promise<MobileUser> => {
  const provider = ctx.context.socialProviders.find(
    (candidate) => candidate.id === input.provider,
  )
  if (!(provider && supportsIdTokenSignIn(provider))) {
    throw APIError.from("NOT_FOUND", {
      code: "PROVIDER_NOT_ENABLED",
      message: "Provider is not enabled",
    })
  }
  if (
    !(await verifyProviderIdToken(provider, input.idToken, input.nonce, ctx))
  ) {
    logger.warn({ provider: input.provider }, "Invalid mobile identity token")
    throw invalidIdToken()
  }

  const tokens = { idToken: input.idToken, user: input.user }
  const userInfo = await provider.getUserInfo(tokens)
  if (!userInfo?.user?.email) {
    throw invalidIdToken("Identity token has no email")
  }
  // Apple always attests the mailbox; refuse a token that does not instead of
  // linking an unverified address into an existing account.
  if (!userInfo.user.emailVerified) {
    throw emailNotVerified()
  }
  const accountId = await resolveAccountId(provider, tokens, userInfo.data)

  const result = await handleOAuthUserInfo(ctx, {
    userInfo: {
      ...userInfo.user,
      email: userInfo.user.email,
      id: accountId,
      name: userInfo.user.name || "",
      image: userInfo.user.image,
      emailVerified: userInfo.user.emailVerified,
    },
    account: {
      providerId: provider.id,
      accountId,
      idToken: input.idToken,
    },
    // AUTH_DISABLE_SIGNUP is enforced by buildDatabaseHooks' user.create.before hook.
    disableSignUp:
      provider.disableImplicitSignUp ||
      provider.options?.disableSignUp ||
      provider.disableSignUp,
    source: {
      method: "oauth",
      oauth: {
        providerId: provider.id,
        profile: { ...userInfo.data },
      },
    },
  })
  if (!result.data) {
    throw unauthorized(
      "OAUTH_LINK_ERROR",
      result.error ?? "Unable to sign in with this provider",
    )
  }

  await ctx.context.internalAdapter.deleteSession(result.data.session.token)
  return result.data.user
}

const resolveAccountId = async (
  provider: IdTokenProvider,
  tokens: AccountSubjectInput["tokens"],
  profile: AccountSubjectInput["profile"],
): Promise<string> => {
  let subject: unknown
  try {
    subject = await provider.accountSubject({ tokens, profile })
  } catch (error) {
    logger.warn(
      { err: error, provider: provider.id },
      "Failed to resolve identity token subject",
    )
    subject = null
  }
  const accountId = subject == null ? "" : String(subject).trim()
  if (!accountId) {
    throw invalidIdToken("Identity token has no subject")
  }
  return accountId
}

/** Atomically consumes a one-time exchange code (single use even under races). */
const consumeExchangeCode = async (
  ctx: AuthContext,
  code: string,
): Promise<ExchangeCodeRecord | null> => {
  const identifier = `${MOBILE_CODE_IDENTIFIER_PREFIX}${await hashExchangeCode(code)}`
  const row =
    await ctx.context.internalAdapter.consumeVerificationValue(identifier)
  if (!row) {
    return null
  }
  try {
    const parsed = JSON.parse(row.value) as Partial<ExchangeCodeRecord>
    if (
      typeof parsed.userId !== "string" ||
      typeof parsed.codeChallenge !== "string"
    ) {
      return null
    }
    // A discover code must never pass as a social one, which skips the recheck.
    if (
      parsed.discover &&
      !(parsed.discover.tenantId && parsed.discover.credentialDigest)
    ) {
      return null
    }
    return {
      userId: parsed.userId,
      deviceId: typeof parsed.deviceId === "string" ? parsed.deviceId : null,
      codeChallenge: parsed.codeChallenge,
      emailVerified: parsed.emailVerified === true,
      discover: parsed.discover,
    }
  } catch {
    return null
  }
}

const storeExchangeCode = async (
  ctx: AuthContext,
  record: ExchangeCodeRecord,
  ttlMs = MOBILE_EXCHANGE_CODE_TTL_MS,
) => {
  const code = createExchangeCode()
  await ctx.context.internalAdapter.createVerificationValue({
    identifier: `${MOBILE_CODE_IDENTIFIER_PREFIX}${await hashExchangeCode(code)}`,
    value: JSON.stringify(record),
    expiresAt: new Date(Date.now() + ttlMs),
  })
  return code
}

type WebHandoffRecord = { userId: string; emailVerified: boolean }

/**
 * A code made before the account was verified belongs to whoever was in it
 * then, not to the person who has since proven the mailbox.
 */
const predatesVerification = (
  record: { emailVerified: boolean },
  user: { emailVerified: boolean },
): boolean => user.emailVerified && !record.emailVerified

const consumeWebHandoffCode = async (
  ctx: AuthContext,
  code: string,
): Promise<WebHandoffRecord | null> => {
  const row = await ctx.context.internalAdapter.consumeVerificationValue(
    `${WEB_HANDOFF_IDENTIFIER_PREFIX}${await hashExchangeCode(code)}`,
  )
  if (!row) {
    return null
  }
  try {
    const parsed = JSON.parse(row.value) as Partial<WebHandoffRecord>
    return typeof parsed.userId === "string"
      ? {
          userId: parsed.userId,
          emailVerified: parsed.emailVerified === true,
        }
      : null
  } catch {
    return null
  }
}

const storeWebHandoffCode = async (ctx: AuthContext, userId: string) => {
  const user = await userService.findById(userId)
  const record: WebHandoffRecord = {
    userId,
    emailVerified: user?.emailVerified === true,
  }
  const code = createExchangeCode()
  await ctx.context.internalAdapter.createVerificationValue({
    identifier: `${WEB_HANDOFF_IDENTIFIER_PREFIX}${await hashExchangeCode(code)}`,
    value: JSON.stringify(record),
    expiresAt: new Date(Date.now() + MOBILE_EXCHANGE_CODE_TTL_MS),
  })
  return code
}

const parseRedirectUri = (value: string | undefined): URL | null => {
  if (!(value && URL.canParse(value))) {
    return null
  }
  const url = new URL(value)
  const scheme = url.protocol.replace(":", "").toLowerCase()
  // Custom schemes only — never an http(s) origin, which could hand the code
  // to a web page.
  if (scheme === "http" || scheme === "https") {
    return null
  }
  return getMobileAppSchemes().includes(scheme) ? url : null
}

const redirectToApp = (
  target: URL,
  params: Record<string, string | undefined>,
): string => {
  const url = new URL(target)
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      url.searchParams.set(key, value)
    }
  }
  return url.toString()
}

/**
 * better-auth plugin: JWT grants for the native mobile app.
 *
 * - `POST /mobile/token`  grants `password`, `exchange_code`, `refresh_token`,
 *   `id_token` (native Sign in with Apple: the provider-signed identity token
 *   is verified server-side; needs `APPLE_APP_BUNDLE_IDS`)
 * - `POST /mobile/discover` sign-in of the shared white-label app, platform host
 *   only: finds the whitelabels an email + password match and answers each with
 *   a one-time code for its own domain (`MOBILE_SHARED_APP_ENABLED`)
 * - `GET  /mobile/callback` end of the browser social-login flow; mints a
 *   one-time code and redirects to `<scheme>://auth-callback?code=`
 * - `POST /mobile/revoke` logout (revokes a refresh-token family)
 * - server-only `mobileChangePassword`, used by `POST /v1/me/password`
 *
 * No session is ever created: access tokens are short-lived JWTs signed by the
 * existing `jwt()` plugin (audience `<builder>/api`), and refresh tokens are
 * opaque, hashed at rest, rotating (reuse revokes the family).
 */
export const mobileAuth = () =>
  ({
    id: "mobile-auth",
    endpoints: {
      mobileToken: createAuthEndpoint(
        MOBILE_TOKEN_PATH,
        { method: "POST", body: tokenRequestSchema },
        async (ctx) => {
          setNoStore(ctx)
          const body = ctx.body

          if (body.grantType === "refresh_token") {
            const rotation = await mobileRefreshTokenService.rotate({
              token: body.refreshToken,
            })
            if (rotation.kind === "reused") {
              logger.warn(
                { userId: rotation.userId, deviceId: rotation.deviceId },
                "Mobile refresh token reuse detected; token family revoked",
              )
              throw unauthorized(
                "REFRESH_TOKEN_REUSED",
                "Refresh token was already used",
              )
            }
            if (rotation.kind === "invalid") {
              throw unauthorized(
                "INVALID_REFRESH_TOKEN",
                "Invalid or expired refresh token",
              )
            }
            const user = await ctx.context.internalAdapter.findUserById(
              rotation.userId,
            )
            if (!user) {
              await mobileRefreshTokenService.revokeAllForUser({
                userId: rotation.userId,
              })
              throw unauthorized(
                "INVALID_REFRESH_TOKEN",
                "Invalid or expired refresh token",
              )
            }
            try {
              await assertAccountIsActive(rotation.userId)
            } catch (error) {
              await mobileRefreshTokenService.revokeAllForUser({
                userId: rotation.userId,
              })
              throw error
            }
            return ctx.json(
              await buildTokenResponse({
                ctx,
                user,
                deviceId: rotation.deviceId,
                refreshToken: rotation.refreshToken,
              }),
            )
          }

          if (body.grantType === "exchange_code") {
            const record = await consumeExchangeCode(ctx, body.code)
            if (!record) {
              throw unauthorized(
                "INVALID_EXCHANGE_CODE",
                "Invalid or expired code",
              )
            }
            if (
              !(await verifyPkceChallenge(
                body.codeVerifier,
                record.codeChallenge,
              ))
            ) {
              throw unauthorized(
                "INVALID_CODE_VERIFIER",
                "Code verifier does not match",
              )
            }
            const user = await ctx.context.internalAdapter.findUserById(
              record.userId,
            )
            if (
              !user ||
              predatesVerification(record, user) ||
              (record.discover &&
                !(await isDiscoverProofValid(
                  ctx.context,
                  user,
                  record.discover,
                )))
            ) {
              throw unauthorized(
                "INVALID_EXCHANGE_CODE",
                "Invalid or expired code",
              )
            }
            const deviceId = body.deviceId ?? record.deviceId ?? createId()
            return ctx.json(await issueTokenResponse({ ctx, user, deviceId }))
          }

          if (body.grantType === "id_token") {
            const user = await authenticateWithIdToken(ctx, body)
            const deviceId = body.deviceId ?? createId()
            return ctx.json(await issueTokenResponse({ ctx, user, deviceId }))
          }

          const user = await authenticateWithPassword(ctx, body)
          const deviceId = body.deviceId ?? createId()
          return ctx.json(await issueTokenResponse({ ctx, user, deviceId }))
        },
      ),

      mobileDiscover: createAuthEndpoint(
        MOBILE_DISCOVER_PATH,
        { method: "POST", body: discoverRequestSchema },
        async (ctx) => {
          setNoStore(ctx)
          if (!isMobileDiscoverAvailable(ctx.headers)) {
            throw APIError.from("NOT_FOUND", {
              code: "NOT_FOUND",
              message: "Not found",
            })
          }
          const { password, codeChallenge, deviceId } = ctx.body
          const email = normalizeCredentialEmail(ctx, ctx.body)
          const result = await discoverWhitelabels(ctx.context, {
            email,
            password,
          })
          if (result.kind === "invalid") {
            throw invalidCredentials()
          }
          if (result.kind === "unverified") {
            throw emailNotVerified()
          }
          const accounts = await Promise.all(
            result.matches.map(
              async ({ userId, emailVerified, proof, account }) => ({
                ...account,
                code: await storeExchangeCode(
                  ctx,
                  {
                    userId,
                    deviceId: deviceId ?? null,
                    codeChallenge,
                    emailVerified,
                    discover: proof,
                  },
                  MOBILE_DISCOVER_CODE_TTL_MS,
                ),
              }),
            ),
          )
          return ctx.json({ accounts } satisfies MobileDiscoverResponse)
        },
      ),

      mobileCallback: createAuthEndpoint(
        "/mobile/callback",
        {
          method: "GET",
          query: z.object({
            redirect_uri: z.string().optional(),
            code_challenge: codeChallengeSchema,
            device_id: deviceIdSchema.optional(),
            state: z.string().max(512).optional(),
          }),
        },
        async (ctx) => {
          const target = parseRedirectUri(ctx.query.redirect_uri)
          if (!target) {
            throw APIError.from("BAD_REQUEST", {
              code: "INVALID_REDIRECT_URI",
              message: "redirect_uri is not an allowed app scheme",
            })
          }
          // A revoked session stays valid in the cookie cache for minutes.
          const session = await getSessionFromCtx(ctx, {
            disableCookieCache: true,
          })
          if (!session) {
            throw ctx.redirect(
              redirectToApp(target, {
                error: "access_denied",
                state: ctx.query.state,
              }),
            )
          }
          const code = await storeExchangeCode(ctx, {
            userId: session.user.id,
            deviceId: ctx.query.device_id ?? null,
            codeChallenge: ctx.query.code_challenge,
            emailVerified: session.user.emailVerified,
          })
          // The social callback minted a browser session as a side effect; the
          // app only ever holds JWT + refresh token, so drop it again.
          await ctx.context.internalAdapter.deleteSession(session.session.token)
          deleteSessionCookie(ctx)
          throw ctx.redirect(
            redirectToApp(target, { code, state: ctx.query.state }),
          )
        },
      ),

      mobileRevoke: createAuthEndpoint(
        "/mobile/revoke",
        {
          method: "POST",
          body: z.object({ refreshToken: z.string().min(1) }),
        },
        async (ctx) => {
          setNoStore(ctx)
          await mobileRefreshTokenService.revokeByToken({
            token: ctx.body.refreshToken,
          })
          return ctx.json({ success: true as const })
        },
      ),

      webHandoff: createAuthEndpoint(
        "/account/handoff",
        {
          method: "GET",
          query: z.object({ code: z.string().optional() }),
        },
        async (ctx) => {
          if (!ctx.query.code) {
            throw ctx.redirect("/auth/sign-in?error=handoff_invalid")
          }
          const record = await consumeWebHandoffCode(ctx, ctx.query.code)
          const user = record ? await userService.findById(record.userId) : null
          if (!(record && user) || predatesVerification(record, user)) {
            throw ctx.redirect("/auth/sign-in?error=handoff_invalid")
          }
          if (user.deletionRequestedAt) {
            throw ctx.redirect("/account/delete?requested=1")
          }
          const session = await ctx.context.internalAdapter.createSession(
            user.id,
          )
          if (!session) {
            throw APIError.from("INTERNAL_SERVER_ERROR", {
              code: "ACCOUNT_HANDOFF_SESSION_FAILED",
              message: "Could not create account handoff session",
            })
          }
          await setSessionCookie(ctx, {
            session,
            user: { ...user, name: user.name ?? "" },
          })
          throw ctx.redirect("/account/delete")
        },
      ),
      mobileCreateWebHandoff: createAuthEndpoint.serverOnly(
        { method: "POST", body: z.object({ userId: z.string().min(1) }) },
        async (ctx) =>
          ctx.json({ code: await storeWebHandoffCode(ctx, ctx.body.userId) }),
      ),

      // Server-only (no HTTP path): reachable solely through
      // `auth.api.mobileChangePassword`, after the caller authenticated the JWT.
      mobileChangePassword: createAuthEndpoint.serverOnly(
        {
          method: "POST",
          body: z.object({
            userId: z.string().min(1),
            currentPassword: z.string().min(1),
            newPassword: z.string().min(1),
            deviceId: deviceIdSchema,
          }),
        },
        async (ctx) => {
          const { userId, currentPassword, newPassword, deviceId } = ctx.body
          const { password, internalAdapter } = ctx.context
          if (
            newPassword.length < password.config.minPasswordLength ||
            newPassword.length > password.config.maxPasswordLength ||
            currentPassword.length > password.config.maxPasswordLength
          ) {
            throw APIError.from("BAD_REQUEST", {
              code: "PASSWORD_LENGTH_INVALID",
              message: "Password length is not allowed",
            })
          }
          const credential = await internalAdapter.findCredentialAccount(userId)
          const matches =
            credential?.password &&
            (await password.verify({
              hash: credential.password,
              password: currentPassword,
            }))
          if (!matches) {
            throw APIError.from("BAD_REQUEST", {
              code: "INVALID_PASSWORD",
              message: "Invalid password",
            })
          }
          if (newPassword === currentPassword) {
            throw APIError.from("BAD_REQUEST", {
              code: "PASSWORD_UNCHANGED",
              message: "New password must be different from the current one",
            })
          }
          await internalAdapter.updatePassword(
            userId,
            await password.hash(newPassword),
          )
          await internalAdapter.deleteUserSessions(userId)
          await userService.clearMustChangePassword(userId)
          // Every device signs in again, except this one, which gets a fresh
          // token family so the forced-change flow does not end in a logout.
          await mobileRefreshTokenService.revokeAllForUser({ userId })
          const user = await internalAdapter.findUserById(userId)
          if (!user) {
            throw unauthorized("INVALID_USER", "User not found")
          }
          const refreshToken = await mobileRefreshTokenService.issue({
            userId,
            deviceId,
          })
          return ctx.json(
            await buildTokenResponse({
              ctx,
              user: { ...user, mustChangePassword: false },
              deviceId,
              refreshToken,
            }),
          )
        },
      ),
    },
    hooks: {
      after: [
        {
          matcher: (context) =>
            context.path === "/change-password" ||
            context.path === "/set-password",
          handler: createAuthMiddleware(async (ctx) => {
            if (isAPIError(ctx.context.returned)) {
              return
            }
            const userId = ctx.context.session?.user.id
            if (userId) {
              await mobileRefreshTokenService.revokeAllForUser({ userId })
            }
          }),
        },
      ],
    },
    rateLimit: [
      {
        pathMatcher: (path: string) =>
          path === MOBILE_TOKEN_PATH || path === MOBILE_DISCOVER_PATH,
        ...SIGN_IN_RATE_LIMIT,
      },
    ],
  }) satisfies BetterAuthPlugin
