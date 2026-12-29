import {
  AuthType,
  type AuthValue,
  type Oauth2AuthValue,
  type Oauth2Config,
} from "./auth"
import type {
  ConnectionConfigField,
  ConnectionDescriptor,
  ConnectionHealth,
  ConnectionKind,
  ConnectionProvider,
  ReuseAuthorizationCheck,
} from "./connection"
import { SdkException } from "./exception"
import { toAppAccessToken } from "./meta-token"
import type { Handler } from "./shared"

type ProbeVerifyOptions = {
  label: string
  isRevoked?: (error: unknown) => boolean
  expiresAt?: string
}

type OAuth2Tokens = Oauth2AuthValue["tokens"]
type OAuth2Config = Pick<
  Oauth2AuthValue,
  "clientId" | "clientSecret" | "verifyToken" | "version"
>
type OAuth2AuthWithMetadata<IMetadata extends Oauth2AuthValue["metadata"]> =
  Oauth2AuthValue &
    (IMetadata extends Record<string, unknown>
      ? { metadata: IMetadata }
      : object)

/** Converts a provider probe into a stable connection-health result. */
export const probeVerify = async (
  probe: () => Promise<unknown>,
  options: ProbeVerifyOptions,
): Promise<ConnectionHealth> => {
  try {
    await probe()
    return options.expiresAt
      ? { ok: true, authExpiresAt: options.expiresAt }
      : { ok: true }
  } catch (error) {
    return {
      ok: false,
      revoked: options.isRevoked?.(error) ?? false,
      error:
        error instanceof Error
          ? error.message
          : `Unable to verify ${options.label}`,
    }
  }
}

/** Identifies Google OAuth failures that require replacing stored credentials. */
export const isGoogleRevokedError = (error: unknown): boolean => {
  const originError =
    error instanceof SdkException ? error.getOriginError() : undefined
  const candidate = originError ?? error
  if (!(candidate instanceof Error && "response" in candidate)) {
    return false
  }

  const response = candidate.response
  if (!response || typeof response !== "object" || !("status" in response)) {
    return false
  }

  const status = typeof response.status === "number" ? response.status : null
  return (
    status === 401 ||
    (status === 400 && candidate.message.includes("invalid_grant"))
  )
}

/** Creates OAuth2 auth with the exact callback URL used for the exchange. */
export const oauth2Auth = <
  IMetadata extends Oauth2AuthValue["metadata"] = undefined,
>(
  config: OAuth2Config,
  callbackUrl: string,
  tokens: OAuth2Tokens,
  metadata?: IMetadata,
): OAuth2AuthWithMetadata<IMetadata> =>
  ({
    authType: AuthType.oauth2,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUrl: callbackUrl,
    ...(config.verifyToken ? { verifyToken: config.verifyToken } : {}),
    ...(config.version ? { version: config.version } : {}),
    tokens,
    ...(metadata ? { metadata } : {}),
  }) as OAuth2AuthWithMetadata<IMetadata>
type GoogleTokenResponse = {
  access_token?: string | null
  expiry_date?: number | null
  refresh_token?: string | null
  scope?: string | null
}

type GoogleOAuthClient = {
  generateAuthUrl: (options: {
    access_type: "offline"
    prompt: "consent"
    scope: string[]
    state: string
  }) => string
  getToken: (code: string) => Promise<{ tokens: GoogleTokenResponse }>
}

type GoogleOAuthConnectionOptions<IConfig extends Oauth2Config> = {
  getClient: (config: IConfig) => GoogleOAuthClient
  scopes: readonly string[]
}

type GoogleOAuthConnectionResult<
  IConfig extends Oauth2Config,
  IAuth extends Oauth2AuthValue,
> = {
  authorizeUrl: (input: {
    credential: IConfig
    callbackUrl: string
    state: string
  }) => string
  exchangeCode: Handler<
    { code: string; callbackUrl: string; credential: IConfig },
    IAuth
  >
}

export const googleTokensToAuth = (
  config: OAuth2Config,
  callbackUrl: string,
  tokens: GoogleTokenResponse,
): Oauth2AuthValue => {
  if (!tokens.access_token) {
    throw new Error("Google OAuth response has no access token")
  }

  if (!tokens.refresh_token) {
    throw new Error("Google OAuth response has no refresh token")
  }

  return {
    ...oauth2Auth(config, callbackUrl, {
      accessToken: tokens.access_token,
      expiresAt: tokens.expiry_date
        ? new Date(tokens.expiry_date).toISOString()
        : undefined,
      refreshToken: tokens.refresh_token,
    }),
    metadata: { scope: tokens.scope },
  }
}

export function googleOAuthConnection<IConfig extends Oauth2Config>(
  options: GoogleOAuthConnectionOptions<IConfig>,
): GoogleOAuthConnectionResult<IConfig, Oauth2AuthValue>
export function googleOAuthConnection<
  IConfig extends Oauth2Config,
  IAuth extends Oauth2AuthValue,
>(
  options: GoogleOAuthConnectionOptions<IConfig> & {
    mapAuth: (auth: Oauth2AuthValue) => IAuth | Promise<IAuth>
  },
): GoogleOAuthConnectionResult<IConfig, IAuth>
export function googleOAuthConnection<
  IConfig extends Oauth2Config,
  IAuth extends Oauth2AuthValue,
>(
  options: GoogleOAuthConnectionOptions<IConfig> & {
    mapAuth?: (auth: Oauth2AuthValue) => IAuth | Promise<IAuth>
  },
) {
  return {
    authorizeUrl: ({
      credential,
      callbackUrl,
      state,
    }: {
      credential: IConfig
      callbackUrl: string
      state: string
    }) =>
      options
        .getClient({ ...credential, redirectUrl: callbackUrl })
        .generateAuthUrl({
          access_type: "offline",
          prompt: "consent",
          scope: [...options.scopes],
          state,
        }),
    exchangeCode: async ({
      code,
      callbackUrl,
      credential,
    }: {
      code: string
      callbackUrl: string
      credential: IConfig
    }) => {
      const config = { ...credential, redirectUrl: callbackUrl }
      const { tokens } = await options.getClient(config).getToken(code)
      const auth = googleTokensToAuth(config, callbackUrl, tokens)
      return options.mapAuth ? await options.mapAuth(auth) : auth
    },
  }
}
type FacebookDialogOptions = {
  clientId: string
  callbackUrl: string
  scopes: readonly string[]
  state: string
  version: string
  authType?: string
}

export const buildFacebookDialogUrl = (
  options: FacebookDialogOptions,
): string => {
  // State is an opaque signed token; URLSearchParams performs its only encoding.
  const params = new URLSearchParams({
    client_id: options.clientId,
    redirect_uri: options.callbackUrl,
    scope: options.scopes.join(","),
    response_type: "code",
    state: options.state,
  })
  if (options.authType) {
    params.set("auth_type", options.authType)
  }
  return `https://www.facebook.com/${options.version}/dialog/oauth?${params.toString()}`
}

/** The `GET /debug_token` fields a reuse decision reads. */
type ReusableMetaTokenData = {
  is_valid?: boolean
  app_id?: string
  /** `USER`, `PAGE`, ...; Meta does not document the full list. */
  type?: string
  scopes?: string[]
  /** Unix seconds; `0` means the token never expires. */
  expires_at?: number
  data_access_expires_at?: number
}

type ReusableMetaTokenRequirements = {
  /** The credential's app: a token of any other app is not reusable. */
  appId: string
  requiredScopes: readonly string[]
  /** Unix seconds; injectable for tests. */
  nowSeconds?: number
}

const USER_TOKEN_TYPE = "USER"

/** An expiry must be present and either `0` (never) or still ahead. */
const isUnexpired = (expiresAt: number | undefined, nowSeconds: number) =>
  expiresAt !== undefined && (expiresAt === 0 || expiresAt > nowSeconds)

/**
 * Whether a `debug_token` answer describes a user-level Meta token the current
 * app may open its account picker with. Fields are Meta's:
 * https://developers.facebook.com/docs/graph-api/reference/debug_token
 */
export const evaluateReusableMetaToken = (
  data: ReusableMetaTokenData,
  requirements: ReusableMetaTokenRequirements,
): Extract<ReuseAuthorizationCheck, "reusable" | "invalid"> => {
  const nowSeconds = requirements.nowSeconds ?? Math.floor(Date.now() / 1000)
  const granted = data.scopes ?? []
  const isReusable =
    data.is_valid === true &&
    data.app_id === requirements.appId &&
    (data.type === undefined || data.type === USER_TOKEN_TYPE) &&
    requirements.requiredScopes.every((scope) => granted.includes(scope)) &&
    isUnexpired(data.expires_at, nowSeconds) &&
    isUnexpired(data.data_access_expires_at, nowSeconds)
  return isReusable ? "reusable" : "invalid"
}

const HTTP_REQUEST_TIMEOUT = 408
const HTTP_TOO_MANY_REQUESTS = 429
const HTTP_SERVER_ERROR = 500

const responseStatusOf = (error: unknown): number | undefined => {
  if (!(error instanceof Error && "response" in error)) {
    return
  }
  const { response } = error
  return typeof response === "object" &&
    response !== null &&
    "status" in response &&
    typeof response.status === "number"
    ? response.status
    : undefined
}

/**
 * True when a failed Graph call carries no answer about the token: a network
 * or timeout failure, 408, 429 or a 5xx. Integration wrappers report transport
 * failures as HTTP 400, so the preserved origin error decides, not the
 * wrapper's status.
 */
const isGraphUnavailableFailure = (error: unknown): boolean => {
  const origin = error instanceof SdkException ? error.getOriginError() : error
  const status =
    origin === undefined && error instanceof SdkException
      ? error.httpStatusCode
      : responseStatusOf(origin)
  return (
    status === undefined ||
    status === HTTP_REQUEST_TIMEOUT ||
    status === HTTP_TOO_MANY_REQUESTS ||
    status >= HTTP_SERVER_ERROR
  )
}

type CheckReusableMetaTokenInput = {
  accessToken: string
  credential: { clientId: string; clientSecret: string; version: string }
  requiredScopes: readonly string[]
  /** The integration's own `GET /debug_token`; one check is one request (`retry: 0`) that `signal` aborts, body included. */
  debugToken: (input: {
    inputToken: string
    appAccessToken: string
    version: string
    retry: 0
    signal: AbortSignal
  }) => Promise<ReusableMetaTokenData>
  /** The integration's own reading of a Graph failure that says "try again later" (a rate limit code on a 400). */
  isTemporaryFailure: (error: unknown) => boolean
}

/**
 * A hung Meta answer must not stall "Add"; an abort is `unavailable`, so the
 * dialog opens instead. It bounds the whole request, response body included
 * (an HTTP client's own `timeout` stops once the headers arrive).
 */
const REUSE_CHECK_TIMEOUT_MS = 5000

/**
 * One `debug_token` call deciding whether a Meta user token the person already
 * granted may skip the consent dialog (`ReuseAuthorization.checkAccessToken`).
 * A failure that says nothing about the token is `unavailable`, never
 * `invalid`; an app saved without its App Secret cannot inspect tokens, so it
 * is `unavailable` with no call.
 */
export const checkReusableMetaToken = async (
  input: CheckReusableMetaTokenInput,
): Promise<ReuseAuthorizationCheck> => {
  const { credential } = input
  if (!credential.clientSecret) {
    return "unavailable"
  }
  const abortOnTimeout = new AbortController()
  const timer = setTimeout(() => abortOnTimeout.abort(), REUSE_CHECK_TIMEOUT_MS)
  let data: ReusableMetaTokenData
  try {
    data = await input.debugToken({
      inputToken: input.accessToken,
      appAccessToken: toAppAccessToken(credential),
      version: credential.version,
      retry: 0,
      signal: abortOnTimeout.signal,
    })
  } catch (error) {
    return isGraphUnavailableFailure(error) || input.isTemporaryFailure(error)
      ? "unavailable"
      : "invalid"
  } finally {
    clearTimeout(timer)
  }
  return evaluateReusableMetaToken(data, {
    appId: credential.clientId,
    requiredScopes: input.requiredScopes,
  })
}

type MetaTokenAuth = {
  clientId: string
  clientSecret: string
  /** Set by an auth that explicitly has no App Secret (the `noClientSecret` marker on `authValueSchema`). */
  noClientSecret?: true
  tokens: { accessToken: string; expiresAt?: string }
  metadata: { version: string }
}

type VerifyGraphTokenOptions = {
  label: string
  debugToken: (input: {
    inputToken: string
    appAccessToken: string
    version: string
  }) => Promise<{ is_valid?: boolean }>
  isRevoked?: (error: unknown) => boolean
  /**
   * How to check a token whose auth declares `noClientSecret` (`debug_token`
   * needs the App Secret): a plain call with the token itself. Without it such a token is
   * checked through `debugToken` like any other.
   */
  probeWithoutSecret?: (input: {
    accessToken: string
    version: string
  }) => Promise<unknown>
}

export const verifyGraphToken =
  <IAuth extends MetaTokenAuth>(options: VerifyGraphTokenOptions) =>
  async ({ auth }: { auth: IAuth }): Promise<ConnectionHealth> => {
    const invalidTokenError = new Error(
      `${options.label} access token is invalid`,
    )
    return await probeVerify(
      async () => {
        if (
          auth.noClientSecret &&
          !auth.clientSecret &&
          options.probeWithoutSecret
        ) {
          await options.probeWithoutSecret({
            accessToken: auth.tokens.accessToken,
            version: auth.metadata.version,
          })
          return
        }
        const token = await options.debugToken({
          inputToken: auth.tokens.accessToken,
          appAccessToken: `${auth.clientId}|${auth.clientSecret}`,
          version: auth.metadata.version,
        })
        if (token.is_valid === false) {
          throw invalidTokenError
        }
        if (token.is_valid !== true) {
          throw new Error(
            `${options.label} token verification returned no validity state`,
          )
        }
      },
      {
        label: options.label,
        expiresAt: auth.tokens.expiresAt,
        isRevoked: (error) =>
          error === invalidTokenError || options.isRevoked?.(error) === true,
      },
    )
  }

type ApiKeyConnectionOptions<IAuth extends AuthValue, IConfig> = {
  displayName: string
  fields?: readonly ConnectionConfigField[]
  buildAuth: (config: IConfig) => Promise<IAuth>
  probe: (auth: IAuth) => Promise<unknown>
  isRevoked?: (error: unknown) => boolean
}

export const apiKeyConnection = <IAuth extends AuthValue, IConfig>(
  options: ApiKeyConnectionOptions<IAuth, IConfig>,
): ConnectionProvider<IAuth, IConfig> & {
  fromCredentials: Handler<IConfig, IAuth>
} => ({
  kind: "integration",
  strategy: "api_key",
  multiAccount: false,
  configFields: options.fields ?? [],
  describe: () => ({
    sourceId: "workspace",
    displayName: options.displayName,
  }),
  fromCredentials: async (config) => {
    const auth = await options.buildAuth(config)
    await options.probe(auth)
    return auth
  },
  verify: async ({ auth }) =>
    await probeVerify(() => options.probe(auth), {
      label: options.displayName,
      isRevoked: options.isRevoked,
    }),
  isRevokedTokenError: options.isRevoked,
})

type SelfServeConnectionOptions<IAuth extends AuthValue> = {
  displayName: string
  multiAccount: false
  multiInstance?: boolean
  configFields?: readonly ConnectionConfigField[]
  kind?: ConnectionKind
  describe?: (auth: IAuth) => ConnectionDescriptor
}

export const selfServeConnection = <IAuth extends AuthValue>(
  options: SelfServeConnectionOptions<IAuth>,
): ConnectionProvider<IAuth> => ({
  kind: options.kind ?? "channel",
  strategy: "self_serve",
  multiAccount: options.multiAccount,
  multiInstance: options.multiInstance,
  configFields: options.configFields ?? [],
  describe:
    options.describe ??
    (() => ({ sourceId: "workspace", displayName: options.displayName })),
  verify: async () => ({ ok: true }),
})
