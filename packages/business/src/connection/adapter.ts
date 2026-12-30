import type { DatabaseClient } from "@chatbotx.io/database/client"
import type {
  CredentialType,
  IntegrationType,
} from "@chatbotx.io/database/partials"
import type { ConnectionModel } from "@chatbotx.io/database/types"
import type {
  AuthValue,
  ConnectionProvider,
  Integration,
  IntegrationDefinition,
} from "@chatbotx.io/sdk"
import type { SelfServeSecret } from "@chatbotx.io/utils/connection"
import type { ConnectionStoreBinding } from "./store-bindings"

export type ConnectionTeardownResult = {
  remoteErrors: string[]
  skipGenericRemoteTeardown: boolean
  withinTransaction: (tx: DatabaseClient) => Promise<void>
  /** Runs once the disconnect transaction has committed; a failure is logged, never fails the disconnect. */
  afterCommit?: () => Promise<void>
}

export type ConnectionTeardownHook = (input: {
  connection: ConnectionModel
  auth: AuthValue
}) => Promise<ConnectionTeardownResult>

/** Undoes what a sign-in that connected nothing left at the provider. */
export type FailedConnectReleaseHook = (input: {
  auth: AuthValue
  /** The account the sign-in was for. */
  sourceId: string
}) => Promise<void>

/**
 * Provider check run inside the transaction that writes a connection's auth,
 * right before the write; it throws to refuse the write, which rolls the
 * transaction back. `incoming` is the auth about to be written. `loadStored`
 * reads the satellite row's current auth `FOR UPDATE` (`undefined` on a first
 * connect) and is lazy on purpose: a guard that takes other locks (a
 * credential) must take them BEFORE calling it, so every path locks in the
 * same order — credential, then Connection, then Page row.
 */
export type AuthWriteGuard = (input: {
  tx: DatabaseClient
  workspaceId: string
  /** Locks the connection's own row (a no-op on a first connect). Take it after the credential locks and before `loadStored`. */
  lockConnection: () => Promise<void>
  loadStored: () => Promise<AuthValue | undefined>
  incoming: AuthValue
}) => Promise<void>

export type { SelfServeSecret } from "@chatbotx.io/utils/connection"

export type SelfServeConnectActor =
  | { actorUserId: string; actorTokenId?: never }
  | { actorTokenId: string; actorUserId?: never }

export type SelfServeConnectHandler = (input: {
  workspaceId: string
  ownerId: string
  actor: SelfServeConnectActor
  config: Record<string, unknown>
}) => Promise<{ connection: ConnectionModel; secret?: SelfServeSecret }>

/**
 * Everything the Connection domain needs for one `IntegrationType`: the
 * runtime `Integration` wrapper (refresh/disconnect), the provider's
 * connect/verify/webhook adapter, and its DB store binding.
 * `@chatbotx.io/connections` assembles `Record<IntegrationType, ConnectionAdapter | null>`
 * from each `integrations/<provider>`'s `connection` export plus
 * `CONNECTION_STORE_BINDINGS` — `null` for types with no connect lifecycle
 * yet (for example `metaCatalog`, `outlookCalendar`, and `threads`).
 */

export type ConnectionAdapter = {
  /**
   * Present for every provider backed by an `integrations/<name>` SDK
   * package (channels + the OAuth2 marketing/calendar integrations).
   * Absent for credential-only AI-key providers (`claude`, `deepseek`,
   * `gemini`, `openrouter`, `openai`, `openaiCompatible`) that have no
   * `integrations/` package — their `ConnectionProvider.verify`/
   * `fromCredentials` call the provider API directly, with no SDK-level
   * message/webhook dispatch to wrap.
   */
  // biome-ignore lint/suspicious/noExplicitAny: definition generics vary per provider
  integration?: Integration<IntegrationDefinition<any, any, any>>
  /**
   * Each provider's `ConnectionProvider<SpecificAuth, SpecificCreds>` is
   * narrower than this field's declared type — the same heterogeneous-registry
   * tradeoff as `integration` above. Callers load the matching row's `auth`
   * for this exact provider, so the narrowing is safe at the call site even
   * though it isn't expressed in this shared type.
   */
  // biome-ignore lint/suspicious/noExplicitAny: heterogeneous registry, see comment above
  provider: ConnectionProvider<any, any>
  /**
   * Absent only for `chatbotx` — the internal built-in channel has no
   * `Integration<Chatbotx>` satellite table; the `Inbox` row itself is the
   * whole connection, so there is nothing for a store binding to load/insert.
   */
  store?: ConnectionStoreBinding
  credentialType?: CredentialType
  /**
   * Provider-specific teardown beyond the generic remote
   * disconnect/webhook-unsubscribe + store row delete the engine's
   * `disconnect` (`packages/connections/src/lifecycle.ts`) already performs.
   * Only Messenger defines one today (wired in
   * `packages/connections/src/registry.ts` from
   * `packages/connections/src/messenger-teardown.ts`): it preserves a
   * Facebook Page webhook subscription still shared with Instagram instead
   * of unsubscribing it, tears down coexist mode, and cleans up
   * `MetaCapiEvent`/tag rows the generic store binding doesn't know about.
   */
  teardown?: ConnectionTeardownHook
  /**
   * `disconnect` returns what the provider-side teardown failed on as the
   * connection's `lastError`, or null. For a provider that has to report a
   * failed teardown although its Connection row is gone: deleting a workspace
   * integration cascades to it, so there is nothing to read back.
   */
  returnsTeardownErrors?: boolean
  /**
   * For a provider whose sign-in already changes the account (LeadConnector
   * installs an app on it): called after a sign-in ended without a connection,
   * never for a replay or a retryable failure. Runs outside any transaction; a
   * failure is logged and never replaces the reason the connect failed.
   */
  releaseFailedConnect?: FailedConnectReleaseHook
  /**
   * Provider-specific refusal of an auth write, evaluated in the write's own
   * transaction (see {@link AuthWriteGuard}). Messenger uses it so a login can
   * never overwrite a pasted System User token and a System User Page can only
   * be bound to the app (and secret) it was connected through.
   */
  authWriteGuard?: AuthWriteGuard
  /**
   * Provisions the channel rows for a `self_serve` provider from its parsed
   * `config`, returning a one-time `secret` when the channel mints one.
   */
  connect?: SelfServeConnectHandler
}

export type ConnectionRegistry = Record<
  IntegrationType,
  ConnectionAdapter | null
>
