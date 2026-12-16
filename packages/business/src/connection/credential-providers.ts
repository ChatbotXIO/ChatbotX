import { toLogSafeError } from "@chatbotx.io/logger"
import {
  AuthType,
  type ConnectionProvider,
  ConnectionProviderRejectedError,
  type SecretTextAuthValue,
} from "@chatbotx.io/sdk"
import {
  SEEDANCE_VENDORS,
  type SeedanceVendor,
  seedanceVendorOfAuth,
} from "@chatbotx.io/utils/video-models"
import ky, { isHTTPError, isNetworkError, isTimeoutError } from "ky"
import {
  type AiKeyProvider,
  verifyAiProviderApiKey,
} from "../integration-ai-provider/verify"
import { verifyElevenLabsApiKey } from "../integration-elevenlabs/verify"
import { validateOpenaiCompatibleBaseUrlForEnvironment } from "../integration-openai-compatible/validate-base-url"
import { verifySeedanceApiKey } from "../integration-seedance/verify"
import { logger } from "../logger"

/**
 * `claude`/`deepseek`/`gemini`/`muse`/`openai`/`openrouter`/`openaiCompatible` have
 * no `integrations/<name>` SDK package (see `packages/connections`'s
 * registry note) — they are workspace-scoped API-key credentials with no
 * inbound webhook or message dispatch. Their `ConnectionProvider` lives here
 * instead of a `connection` field on an `IntegrationDefinition`.
 */
const secretTextAuth = (secretText: string): SecretTextAuthValue => ({
  authType: AuthType.secretText,
  secretText,
})

const makeAiKeyProvider = (
  provider: AiKeyProvider,
  displayName: string,
): ConnectionProvider<SecretTextAuthValue, { apiKey: string }> => ({
  kind: "integration",
  strategy: "api_key",
  multiAccount: false,
  configFields: [
    {
      name: "apiKey",
      type: "secret",
      required: true,
      labelKey: `integrations.${provider}.fields.apiKey`,
    },
  ],
  // Auth carries only the secret — there is no external account id or name
  // to surface, so `sourceId` is the workspace singleton and `displayName`
  // is the fixed provider label.
  describe: () => ({ sourceId: "workspace", displayName }),
  fromCredentials: async ({ apiKey }) => {
    const validation = await verifyAiProviderApiKey(provider, apiKey)
    if (validation === "invalid") {
      throw new ConnectionProviderRejectedError(
        `Invalid ${displayName} API key`,
      )
    }
    if (validation === "unknown") {
      throw new Error(`Unable to verify ${displayName} API key`)
    }
    return secretTextAuth(apiKey)
  },
  verify: async ({ auth }) => {
    const validation = await verifyAiProviderApiKey(provider, auth.secretText)
    if (validation === "valid") {
      return { ok: true }
    }
    if (validation === "invalid") {
      return { ok: false, revoked: true, error: "Invalid API key" }
    }
    return { ok: false, revoked: false, error: "Unable to verify API key" }
  },
  // Rejection is detected by the same live "list models" probe used for
  // `verify`/`fromCredentials` (HTTP 401/403) — there is no separate revoked-
  // token error shape for a bare API key, so this always returns `false`;
  // `verify` is what surfaces the unhealthy state.
  isRevokedTokenError: () => false,
})

export const claudeConnectionProvider = makeAiKeyProvider("claude", "Claude")
export const deepseekConnectionProvider = makeAiKeyProvider(
  "deepseek",
  "DeepSeek",
)
export const geminiConnectionProvider = makeAiKeyProvider("gemini", "Gemini")
export const museConnectionProvider = makeAiKeyProvider("muse", "Muse")
export const openaiConnectionProvider = makeAiKeyProvider("openai", "OpenAI")
export const openrouterConnectionProvider = makeAiKeyProvider(
  "openrouter",
  "OpenRouter",
)

/**
 * Seedance (AI video) is an API-key credential like the AI providers above,
 * but its key is checked against its vendor's own free probe, not a
 * list-models call. The vendor is stored with the key: it is sent to that one
 * only (`seedanceVendorOfAuth`).
 */
export const seedanceConnectionProvider: ConnectionProvider<
  SecretTextAuthValue,
  { apiKey: string; vendor?: SeedanceVendor }
> = {
  kind: "integration",
  strategy: "api_key",
  multiAccount: false,
  configFields: [
    {
      name: "apiKey",
      type: "secret",
      required: true,
      labelKey: "integrations.seedance.fields.apiKey",
    },
    {
      name: "vendor",
      type: "enum",
      // Left out: BytePlus, the only one before there was a choice.
      required: false,
      enumValues: [...SEEDANCE_VENDORS],
      labelKey: "integrations.seedance.fields.vendor",
    },
  ],
  describe: () => ({ sourceId: "workspace", displayName: "Seedance" }),
  fromCredentials: async ({ apiKey, vendor = "byteplus" }) => {
    const validation = await verifySeedanceApiKey(apiKey, vendor)
    if (validation === "invalid") {
      throw new ConnectionProviderRejectedError("Invalid Seedance API key")
    }
    if (validation === "unknown") {
      throw new Error("Unable to verify Seedance API key")
    }
    return { ...secretTextAuth(apiKey), vendor }
  },
  verify: async ({ auth }) => {
    const validation = await verifySeedanceApiKey(
      auth.secretText,
      seedanceVendorOfAuth(auth),
    )
    if (validation === "valid") {
      return { ok: true }
    }
    if (validation === "invalid") {
      return { ok: false, revoked: true, error: "Invalid API key" }
    }
    return { ok: false, revoked: false, error: "Unable to verify API key" }
  },
  isRevokedTokenError: () => false,
}

/**
 * ElevenLabs (voice-over) is an API-key credential like Seedance, checked
 * against its own free voice-search call.
 */
export const elevenlabsConnectionProvider: ConnectionProvider<
  SecretTextAuthValue,
  { apiKey: string }
> = {
  kind: "integration",
  strategy: "api_key",
  multiAccount: false,
  configFields: [
    {
      name: "apiKey",
      type: "secret",
      required: true,
      labelKey: "integrations.elevenlabs.fields.apiKey",
    },
  ],
  describe: () => ({ sourceId: "workspace", displayName: "ElevenLabs" }),
  fromCredentials: async ({ apiKey }) => {
    const validation = await verifyElevenLabsApiKey(apiKey)
    if (validation === "invalid") {
      throw new ConnectionProviderRejectedError("Invalid ElevenLabs API key")
    }
    if (validation === "unknown") {
      throw new Error("Unable to verify ElevenLabs API key")
    }
    return secretTextAuth(apiKey)
  },
  verify: async ({ auth }) => {
    const validation = await verifyElevenLabsApiKey(auth.secretText)
    if (validation === "valid") {
      return { ok: true }
    }
    if (validation === "invalid") {
      return { ok: false, revoked: true, error: "Invalid API key" }
    }
    return { ok: false, revoked: false, error: "Unable to verify API key" }
  },
  isRevokedTokenError: () => false,
}

const OPENAI_COMPATIBLE_VERIFY_TIMEOUT_MS = 10_000
const TRAILING_SLASH_RE = /\/$/

type OpenaiCompatibleCredentials = { apiKey: string; baseURL: string }

type OpenaiCompatibleAuthValue = SecretTextAuthValue & { baseURL: string }

/**
 * OpenAI-compatible presets have no fixed provider host, so verification
 * calls the user-supplied `baseURL`'s `/models` endpoint directly (the same
 * OpenAI-style contract every compatible provider implements) rather than
 * reusing `verifyAiProviderApiKey`'s fixed per-provider URL table.
 */
export const openaiCompatibleConnectionProvider: ConnectionProvider<
  OpenaiCompatibleAuthValue,
  OpenaiCompatibleCredentials
> = {
  kind: "integration",
  strategy: "api_key",
  multiAccount: false,
  configFields: [
    {
      name: "baseURL",
      type: "url",
      required: true,
      labelKey: "integrations.openaiCompatible.fields.baseURL",
    },
    {
      name: "apiKey",
      type: "secret",
      required: true,
      labelKey: "integrations.openaiCompatible.fields.apiKey",
    },
  ],
  // `sourceId` is the per-connection identity the `Connection` table's
  // `(workspaceId, provider, sourceId)` unique key enforces — unlike the
  // single-row AI-key providers above, `openaiCompatible` deliberately
  // permits multiple rows per workspace (see `store-bindings.ts`'s
  // `WorkspaceSatelliteTable` doc), so the identity must vary per
  // connection. `auth.baseURL` (already validated/normalized by
  // `fromCredentials`) is that identity: two different endpoints are two
  // different connections; reconnecting the SAME endpoint collides on
  // purpose, mirroring every other provider's "already connected" guard.
  describe: (auth) => ({
    sourceId: auth.baseURL,
    displayName: "OpenAI-compatible",
  }),
  fromCredentials: async ({ apiKey, baseURL }) => {
    // SSRF guard: without this, a workspace token can drive `ky.get` at an
    // arbitrary attacker-chosen host (including internal/metadata
    // addresses like 169.254.169.254), and the distinct error branches
    // below (401/403 vs timeout vs network vs generic) leak enough signal
    // to use this endpoint as a port scanner. The legacy
    // `integration-openai-compatible` connect path already gates on this;
    // this credential-strategy path must too. Use the validated/normalized
    // URL it returns, not the raw input, for the actual probe.
    const validatedBaseUrl =
      await validateOpenaiCompatibleBaseUrlForEnvironment(baseURL)
    const health = await verifyOpenaiCompatibleEndpoint(
      validatedBaseUrl,
      apiKey,
    )
    if (!health.ok) {
      if (health.rejected) {
        throw new ConnectionProviderRejectedError(health.error)
      }
      throw new Error(health.error)
    }
    return {
      authType: AuthType.secretText,
      baseURL: validatedBaseUrl,
      secretText: apiKey,
    }
  },
  verify: async ({ auth }) => {
    // Re-run the same SSRF guard `fromCredentials` used at connect time:
    // `auth.baseURL` is attacker-influenced and this runs on every health
    // check/reconnect, so a host that later re-resolves to an internal/
    // metadata address (DNS rebind, infra change) must be blocked again
    // here rather than trusting the one-time validation from connect.
    let validatedBaseUrl: string
    try {
      validatedBaseUrl = await validateOpenaiCompatibleBaseUrlForEnvironment(
        auth.baseURL,
      )
    } catch (err) {
      logger.warn(
        { err: toLogSafeError(err) },
        "OpenAI-compatible endpoint verification blocked by SSRF guard",
      )
      return {
        ok: false,
        revoked: false,
        error:
          err instanceof Error
            ? err.message
            : "OpenAI-compatible base URL is not allowed.",
      }
    }
    const health = await verifyOpenaiCompatibleEndpoint(
      validatedBaseUrl,
      auth.secretText,
    )
    if (health.ok) {
      return health
    }
    return {
      ok: false,
      revoked: health.revoked,
      error: health.error,
    }
  },
  isRevokedTokenError: () => false,
}

const verifyOpenaiCompatibleEndpoint = async (
  baseURL: string,
  apiKey: string,
): Promise<
  | { ok: true }
  | { ok: false; error: string; rejected: boolean; revoked: boolean }
> => {
  try {
    await ky.get(`${baseURL.replace(TRAILING_SLASH_RE, "")}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      timeout: OPENAI_COMPATIBLE_VERIFY_TIMEOUT_MS,
      retry: 0,
      redirect: "manual",
    })
    return { ok: true }
  } catch (err) {
    logger.warn(
      { err: toLogSafeError(err) },
      "OpenAI-compatible endpoint verification failed",
    )
    // Every branch below fails closed: a baseURL the caller cannot reach —
    // wrong host, wrong path, or an unresponsive provider — is unhealthy.
    // A genuine 401 is terminally revoked; every other failure is retryable.
    if (isHTTPError(err)) {
      const { status } = err.response
      if (status === 401) {
        return {
          ok: false,
          revoked: true,
          rejected: true,
          error: "Invalid API key",
        }
      }
      if (status === 403) {
        return {
          ok: false,
          revoked: false,
          rejected: true,
          error: "Invalid API key",
        }
      }
      if (status >= 300 && status < 400) {
        return {
          ok: false,
          revoked: false,
          rejected: true,
          error: "Unexpected redirect",
        }
      }
      return {
        ok: false,
        revoked: false,
        rejected: status >= 400 && status < 500,
        error: `Unexpected response from the endpoint (HTTP ${status})`,
      }
    }
    if (isTimeoutError(err)) {
      return {
        ok: false,
        revoked: false,
        rejected: false,
        error: "The endpoint did not respond in time",
      }
    }
    if (isNetworkError(err)) {
      return {
        ok: false,
        revoked: false,
        rejected: false,
        error: "Unable to reach the endpoint",
      }
    }
    return {
      ok: false,
      revoked: false,
      rejected: false,
      error: "Unable to verify the endpoint",
    }
  }
}
