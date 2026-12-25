import type {
  ConnectionConfigField,
  ConnectionKind,
} from "@chatbotx.io/utils/connection"
import type { AuthValue } from "./auth"
import type { Handler } from "./shared"

/**
 * How a connection is established. Kept as an open string-literal union so a
 * future strategy (QR login, device code, OAuth1, "paste callback URL") is
 * additive — a new literal here plus a new `ConnectSessionNextAction.type`,
 * never a new table or a breaking change to `ConnectionProvider`.
 */
export type ConnectionStrategy =
  | "oauth_redirect"
  | "oauth_popup"
  | "token"
  | "api_key"
  | "self_serve"

export type {
  ConnectionConfigField,
  ConnectionKind,
  ConnectSessionNextAction,
} from "@chatbotx.io/utils/connection"

export type ConnectionHealth =
  | { ok: true; authExpiresAt?: string }
  | { ok: false; revoked: boolean; error: string }

/** Human-facing identity of a connected account, derived from its auth/profile data. */
export type ConnectionDescriptor = {
  sourceId: string
  displayName: string
  authExpiresAt?: string
  avatarUrl?: string
}

/**
 * Why a listed account cannot be connected. Machine values: the shared flow
 * stores them as the target's `disabledReason` and the UI translates them.
 */
export const connectionCandidateUnavailableReasons = [
  "insufficientPermissions",
  "missingAccessToken",
] as const
export type ConnectionCandidateUnavailableReason =
  (typeof connectionCandidateUnavailableReasons)[number]

/** Narrows a stored open string (e.g. a target's `disabledReason`) to a known reason. */
export const isConnectionCandidateUnavailableReason = (
  value: string,
): value is ConnectionCandidateUnavailableReason =>
  (connectionCandidateUnavailableReasons as readonly string[]).includes(value)

/**
 * One target surfaced by `listCandidates` during a connect session — carries
 * auth, never persisted as-is. A candidate with `unavailableReason` is shown
 * but cannot be selected, and its auth is never stored.
 */
export type ConnectionCandidate<IAuth extends AuthValue = AuthValue> =
  ConnectionDescriptor & {
    alreadyConnected?: "this_workspace" | "other_workspace"
    unavailableReason?: ConnectionCandidateUnavailableReason
    auth: IAuth
  }

/** Provider-specific platform credential or direct connection input. */
export type ConnectionCredential = unknown

type ConnectionProviderCommon<IAuth extends AuthValue> = {
  kind: ConnectionKind
  configFields: readonly ConnectionConfigField[]
  multiInstance?: boolean
  describe: (auth: IAuth) => ConnectionDescriptor
  candidateToConfig?: (auth: IAuth) => Record<string, unknown>
  verify: Handler<{ auth: IAuth }, ConnectionHealth>
  isRevokedTokenError?: (error: unknown) => boolean
  /**
   * The stored auth is a credential a person pasted and only a person can
   * replace (a Meta System User page token): refresh and OAuth reconnect refuse
   * it instead of exchanging or overwriting it.
   */
  isManualTokenAuth?: (auth: IAuth) => boolean
  webhook?: {
    subscribe: Handler<{ auth: IAuth }, void>
    unsubscribe: Handler<{ auth: IAuth }, void>
  }
}

type OAuthStrategy<IAuth extends AuthValue, ICreds> = {
  strategy: Extract<ConnectionStrategy, "oauth_redirect" | "oauth_popup">
  authorizeUrl: (input: {
    credential: ICreds
    callbackUrl: string
    state: string
  }) => string
  exchangeCode: Handler<
    { code: string; callbackUrl: string; credential: ICreds },
    IAuth
  >
  fromCredentials?: never
}

type CredentialStrategy<IAuth extends AuthValue, ICreds> = {
  strategy: Extract<ConnectionStrategy, "token" | "api_key">
  authorizeUrl?: never
  exchangeCode?: never
  fromCredentials: Handler<ICreds, IAuth>
}

type SelfServeStrategy<IAuth extends AuthValue, ICreds> = {
  strategy: Extract<ConnectionStrategy, "self_serve">
  authorizeUrl?: never
  exchangeCode?: never
  fromCredentials?: Handler<ICreds, IAuth>
}

type MultiAccount<IAuth extends AuthValue> = {
  multiAccount: true
  listCandidates: Handler<{ auth: IAuth }, ConnectionCandidate<IAuth>[]>
}

type SingleAccount = {
  multiAccount: false
  listCandidates?: never
}

export type ConnectionProvider<
  IAuth extends AuthValue = AuthValue,
  ICreds = ConnectionCredential,
> = ConnectionProviderCommon<IAuth> &
  (
    | OAuthStrategy<IAuth, ICreds>
    | CredentialStrategy<IAuth, ICreds>
    | SelfServeStrategy<IAuth, ICreds>
  ) &
  (MultiAccount<IAuth> | SingleAccount)
