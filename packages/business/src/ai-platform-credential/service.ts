import {
  type AiPlatformAgentProvider,
  type AiPlatformCredentialKind,
  type AiPlatformCredentialProvider,
  type AiPlatformRouterProvider,
  aiPlatformAgentProviders,
  aiPlatformRouterProviders,
  type CredentialEncrypted,
  hasRequiredPlatformAiCapability,
  isPlatformAiPolicyAllowed,
  type PlatformAiCapability,
  type PlatformAiPolicyRow,
  platformAiCatalogFor,
  platformAiCredentialAadFor,
  platformAiCredentialSecretSchema,
  platformAiPolicyRowsSchema,
  ROOT_TENANT_ID,
  requiredPlatformAiCapabilityFor,
} from "@chatbotx.io/database/partials"
import { normalizeLegacyAIModelId } from "@chatbotx.io/database/partials/ai-models/legacy"
import {
  platformAiCredentialRepository,
  platformAiModelPolicyRepository,
} from "@chatbotx.io/database/repositories"
import { encryptUtils } from "@chatbotx.io/encryption"
import { withCache } from "@chatbotx.io/redis"
import { dispatchAuditRecordSafely } from "../audit/dispatcher"
import { BaseService } from "../base.service"
import { runDecisionConformanceTest } from "../decision/conformance"
import { ChatbotXException } from "../errors"
import { verifyAiProviderApiKey } from "../integration-ai-provider/verify"
import { logger } from "../logger"
import { canUseOwnCredentials } from "../platform-credential/can-use-own-credentials"
import { resolveCredentialOwnerIdForWorkspace } from "../platform-credential/credential-owner"
import { workspaceService } from "../workspace/service"
import {
  aiPlatformUnavailableException,
  assertPlatformAiProvidersEnabled,
  isPlatformAiProvidersEnabled,
} from "./feature-gate"
import { registerPlatformModelChecker } from "./model-gate-registry"
import {
  aiPlatformModelNotEnabledException,
  aiPlatformRequiredModelMissingException,
  describePolicyDiff,
  PLATFORM_AI_GATE_TTL_SECONDS,
  PLATFORM_AI_POLICY_DISPLAY_TTL_SECONDS,
  type PlatformAiGateCacheValue,
  type PlatformAiModelGate,
  platformAiPolicyCacheTag,
  toModelGate,
} from "./policy"
import { findStoredAgentModel, isPlatformManagedAgent } from "./stored-model"
import {
  type AiPlatformAvailability,
  type AiPlatformAvailableModel,
  type AiPlatformUnavailableReason,
  type PlatformCredentialScope,
  type PlatformLlmGrant,
  type PlatformRouterGrant,
  sealPlatformGrant,
} from "./types"

type Slot = {
  kind: AiPlatformCredentialKind
  provider: AiPlatformCredentialProvider
}

/** How long "this owner has no key for this slot" is cached; a save clears it at once via the tag. */
const MISSING_PROJECTION_TTL_SECONDS = 300

/**
 * What the cache holds: no ciphertext, no key. A missing row is the
 * `{ exists: false }` sentinel because `withCache` never stores `null`, and
 * almost every workspace has no reseller key — without it each AI call would
 * query the database.
 */
type CredentialProjection =
  | { exists: true; id: string; enabled: boolean; updatedAt: string }
  | { exists: false }

/** `userId` omitted = the platform (ChatbotX) key. */
type SlotScope = { userId?: string }

export type AiPlatformSettingsInput = {
  /** Blank keeps the stored key. */
  apiKey?: string
  enabled: boolean
  /**
   * The key's whole model policy, saved with the key in one transaction. A key
   * can only be on when it enables the capability its kind needs.
   */
  rows: unknown
}

/**
 * An AI Router key is checked with the first routerEvaluation model of its own
 * policy, so there is no separate test model to enter.
 */
export type AiRouterPlatformSettingsInput = AiPlatformSettingsInput

/** Admin-only view of one slot. Never carries the key or ciphertext. */
export type AiPlatformCredentialAdminView = {
  kind: AiPlatformCredentialKind
  provider: AiPlatformCredentialProvider
  configured: boolean
  enabled: boolean
  updatedAt: Date | null
  /** Enabled policy rows; `0` on a configured key = workspaces get no model. */
  modelCount: number
}

/** The admin editor's view of one credential's policy. */
export type AiPlatformPolicyAdminView = {
  configured: boolean
  rows: PlatformAiPolicyRow[]
}

type Actor = { userId: string }

type SlotState =
  | {
      ok: true
      scope: PlatformCredentialScope
      projection: { id: string; enabled: boolean; updatedAt: string }
    }
  | { ok: false; reason: AiPlatformUnavailableReason }

/**
 * What decides which row serves a workspace. `isTenantWorkspace` comes from
 * `workspace.tenantId`, never from `credentialOwnerId`: that falls back to
 * `workspace.ownerId` when the tenant row is missing, which would leak into the
 * ChatbotX key.
 */
type WorkspaceCredentialScope = {
  credentialOwnerId: string
  isTenantWorkspace: boolean
}

type WorkspaceState =
  | ({ ok: true; ownerId: string } & WorkspaceCredentialScope)
  | { ok: false; reason: AiPlatformUnavailableReason }

export const aiPlatformCredentialCacheTag = (slot: {
  userId?: string | null
  kind: AiPlatformCredentialKind
  provider: AiPlatformCredentialProvider
}): string =>
  `ai-platform-credential:${slot.userId ?? "platform"}:${slot.kind}:${slot.provider}`

const slotLabel = (slot: Slot) => `${slot.kind}:${slot.provider}`

const ownerSuffix = (userId: string | undefined) =>
  userId ? ` for owner ${userId}` : ""

const toAvailability = <P extends string>(
  provider: P,
  state: SlotState,
  models: AiPlatformAvailableModel[],
  usesPlatformKey: boolean,
): AiPlatformAvailability<P> => ({
  provider,
  available: state.ok,
  ...(state.ok ? {} : { reason: state.reason }),
  models: state.ok ? models : [],
  usesPlatformKey,
})

const slotKindFor = (
  provider: AiPlatformCredentialProvider,
): AiPlatformCredentialKind =>
  aiPlatformRouterProviders.safeParse(provider).success ? "router" : "agent"

const apiKeyInvalidException = () =>
  new ChatbotXException("The API key is invalid", "aiApiKeyInvalid", 422)

const apiKeyRequiredException = () =>
  new ChatbotXException("An API key is required", "aiApiKeyRequired", 422)

/**
 * Platform-managed AI provider keys (`PlatformAiCredential`). Two flows that
 * never mix, decided by `workspace.tenantId`:
 * - a workspace of a reseller tenant uses ONLY its reseller's row — no row is
 *   `notConfigured`, never the ChatbotX key (an AI key costs per call);
 * - a root-tenant workspace uses its owner's row when there is one, else the
 *   ChatbotX key.
 * A row that exists but is off, unreadable or rejected never falls back.
 *
 * Three groups, never mixed:
 * - display (`getAvailability`, `listAvailability`, `getRouterAvailability`,
 *   `listRouterAvailability`) and save-time checks
 *   (`assertPlatformConnectionAllowed`, `assertPlatformRouterConnectionAllowed`)
 *   — no decrypt, no admission, no provider call;
 * - runtime (`resolvePlatformLlmGrant`, `resolvePlatformRouterGrant`) — the
 *   only methods that decrypt, still without admission;
 * - admin (`listSettings`, `saveProvider`, `removeProvider`, `saveRouter`,
 *   `removeRouter`) — `userId` undefined is the platform key (super admin);
 *   a `userId` is that user's own key (reseller).
 */
class AiPlatformCredentialService extends BaseService {
  // ─── Display ──────────────────────────────────────────────────────────────

  async getAvailability(props: {
    workspaceId: string
    provider: AiPlatformAgentProvider
  }): Promise<AiPlatformAvailability> {
    const state = await this.evaluateForWorkspace({
      workspaceId: props.workspaceId,
      slot: { kind: "agent", provider: props.provider },
    })
    const [models, usesPlatformKey] = await Promise.all([
      this.modelsForState(state),
      isPlatformManagedAgent(props.workspaceId, props.provider),
    ])
    return toAvailability(props.provider, state, models, usesPlatformKey)
  }

  async listAvailability(props: {
    workspaceId: string
  }): Promise<AiPlatformAvailability[]> {
    return await Promise.all(
      aiPlatformAgentProviders.options.map((provider) =>
        this.getAvailability({ workspaceId: props.workspaceId, provider }),
      ),
    )
  }

  async getRouterAvailability(props: {
    workspaceId: string
    providerKind: AiPlatformRouterProvider
  }): Promise<AiPlatformAvailability<AiPlatformRouterProvider>> {
    const state = await this.evaluateForWorkspace({
      workspaceId: props.workspaceId,
      slot: { kind: "router", provider: props.providerKind },
    })
    return toAvailability(
      props.providerKind,
      state,
      await this.modelsForState(state),
      false,
    )
  }

  async listRouterAvailability(props: {
    workspaceId: string
  }): Promise<AiPlatformAvailability<AiPlatformRouterProvider>[]> {
    return await Promise.all(
      aiPlatformRouterProviders.options.map((providerKind) =>
        this.getRouterAvailability({
          workspaceId: props.workspaceId,
          providerKind,
        }),
      ),
    )
  }

  // ─── Save-time checks ─────────────────────────────────────────────────────

  /**
   * Throws `aiPlatformUnavailable` (409, `data.reason`) unless the workspace
   * may opt in to the platform key now.
   */
  async assertPlatformConnectionAllowed(props: {
    workspaceId: string
    provider: AiPlatformAgentProvider
  }): Promise<void> {
    await this.assertAllowed({
      workspaceId: props.workspaceId,
      slot: { kind: "agent", provider: props.provider },
    })
  }

  async assertPlatformRouterConnectionAllowed(props: {
    workspaceId: string
    providerKind: AiPlatformRouterProvider
  }): Promise<void> {
    await this.assertAllowed({
      workspaceId: props.workspaceId,
      slot: { kind: "router", provider: props.providerKind },
    })
  }

  /**
   * The opt-in gate shared by every path that stores a platform-managed AI
   * integration (UI action, `POST /v1/connections`, `PATCH
   * /v1/integrations/ai/{provider}`): availability (no admission, no provider
   * call) plus the caller's explicit confirmation that provider calls will use
   * the platform's key and send the workspace's content to that provider.
   */
  async acceptPlatformConnection(props: {
    workspaceId: string
    provider: string
    acceptedPlatformKey: unknown
    /**
     * The model the request sets; omitted = the model already stored (a
     * switch of `credentialSource` alone). Must be enabled for `chat` on the
     * credential serving the workspace.
     */
    model?: unknown
  }): Promise<{ defaultModel?: string }> {
    const provider = aiPlatformAgentProviders.safeParse(props.provider)
    if (!provider.success) {
      throw aiPlatformUnavailableException("notConfigured")
    }
    await this.assertPlatformConnectionAllowed({
      workspaceId: props.workspaceId,
      provider: provider.data,
    })
    this.assertConfirmed(props.acceptedPlatformKey)
    const model =
      typeof props.model === "string" && props.model.trim()
        ? props.model.trim()
        : await findStoredAgentModel(props.workspaceId, provider.data)
    if (model) {
      await this.assertPlatformModelAllowed({
        workspaceId: props.workspaceId,
        provider: provider.data,
        model: normalizeLegacyAIModelId(provider.data, model),
        capability: "chat",
      })
      return {}
    }
    // No model sent and none stored: the connection must not fall back to the
    // provider's built-in default (the admin may not have enabled it), so it
    // starts on the first chat model the platform key enables.
    return { defaultModel: await this.findDefaultChatModel(props) }
  }

  /**
   * The first enabled `chat` model of the credential serving the workspace, in
   * catalog order (the order the model pickers list them). A key that is on
   * always has one (`parseKeyPolicy`); none means the key changed under us.
   */
  private async findDefaultChatModel(props: {
    workspaceId: string
    provider: string
  }): Promise<string> {
    const provider = aiPlatformAgentProviders.parse(props.provider)
    const { models } = await this.getAvailability({
      workspaceId: props.workspaceId,
      provider,
    })
    const order = new Map(
      platformAiCatalogFor(provider).map((entry, index) => [
        entry.model,
        index,
      ]),
    )
    const [first] = models
      .filter((entry) => entry.capability === "chat")
      .sort(
        (a, b) =>
          (order.get(a.model) ?? Number.MAX_SAFE_INTEGER) -
          (order.get(b.model) ?? Number.MAX_SAFE_INTEGER),
      )
    if (!first) {
      throw aiPlatformUnavailableException("notConfigured")
    }
    return first.model
  }

  /** Same gate for an AI Router connection on the platform key. */
  async acceptPlatformRouterConnection(props: {
    workspaceId: string
    providerKind: AiPlatformRouterProvider
    acceptedPlatformKey: unknown
  }): Promise<void> {
    await this.assertPlatformRouterConnectionAllowed(props)
    this.assertConfirmed(props.acceptedPlatformKey)
  }

  /**
   * The save-time model gate shared by every write that stores a model on the
   * platform source (AI connection, flow publish, inbox translation, social
   * post feed, AI Router connection/profile): resolves the credential that
   * serves the workspace (no decrypt) and requires an enabled policy row for
   * (model, capability). The runtime gate is the real stop; this turns a
   * guaranteed runtime failure into a validation error.
   */
  async assertPlatformModelAllowed(props: {
    workspaceId: string
    provider: AiPlatformCredentialProvider
    model: string
    capability: PlatformAiCapability
  }): Promise<void> {
    const gate = await this.checkPlatformModelAllowed(props)
    if (!gate.ok) {
      throw gate.reason === "modelNotEnabled"
        ? aiPlatformModelNotEnabledException({
            model: props.model,
            capability: props.capability,
            reason: gate.reason,
          })
        : aiPlatformUnavailableException(gate.reason)
    }
  }

  /** Non-throwing form of `assertPlatformModelAllowed` (draft/template warnings). */
  async checkPlatformModelAllowed(props: {
    workspaceId: string
    provider: AiPlatformCredentialProvider
    model: string
    capability: PlatformAiCapability
  }): Promise<
    | { ok: true }
    | { ok: false; reason: AiPlatformUnavailableReason | "modelNotEnabled" }
  > {
    const state = await this.evaluateForWorkspace({
      workspaceId: props.workspaceId,
      slot: { kind: slotKindFor(props.provider), provider: props.provider },
    })
    if (!state.ok) {
      return { ok: false, reason: state.reason }
    }
    const gate = await this.readModelGate({
      credentialId: state.projection.id,
      model: props.model,
      capability: props.capability,
    })
    return gate.ok ? { ok: true } : { ok: false, reason: gate.reason }
  }

  /**
   * The model gate for one credential: its switch and the policy row of one
   * (model, capability), in ONE query, cached
   * `PLATFORM_AI_GATE_TTL_SECONDS` under `platform-ai-policy:{credentialId}`.
   * Negative results and the deleted-credential sentinel are cached too. No
   * secret is read. Used by the runtime admission and by save-time checks.
   */
  readModelGate(props: {
    credentialId: string
    model: string
    capability: PlatformAiCapability
  }): Promise<PlatformAiModelGate> {
    const tag = platformAiPolicyCacheTag(props.credentialId)
    return withCache<PlatformAiGateCacheValue>(
      `platform-ai-gate:${props.credentialId}:${props.model}:${props.capability}`,
      async () => {
        const row = await platformAiModelPolicyRepository.findGateRow(props)
        return row
          ? {
              exists: true,
              enabled: row.enabled,
              deductionMessages: row.deductionMessages,
            }
          : { exists: false }
      },
      { ttl: PLATFORM_AI_GATE_TTL_SECONDS, tags: [tag] },
    ).then(toModelGate)
  }

  /** Throwing form of `readModelGate`; returns the deduction to reserve. */
  async assertModelEnabled(props: {
    credentialId: string
    model: string
    capability: PlatformAiCapability
  }): Promise<number> {
    const gate = await this.readModelGate(props)
    if (!gate.ok) {
      throw gate.reason === "modelNotEnabled"
        ? aiPlatformModelNotEnabledException({ ...props, reason: gate.reason })
        : aiPlatformUnavailableException(gate.reason)
    }
    return gate.deductionMessages
  }

  /**
   * Display only (public catalog, picker): the enabled policy of a credential,
   * cached `PLATFORM_AI_POLICY_DISPLAY_TTL_SECONDS`. Never a runtime gate.
   */
  listAvailableModels(props: {
    credentialId: string
  }): Promise<AiPlatformAvailableModel[]> {
    return withCache<AiPlatformAvailableModel[]>(
      `${platformAiPolicyCacheTag(props.credentialId)}:models`,
      () =>
        platformAiModelPolicyRepository.listForCredential({
          credentialId: props.credentialId,
        }),
      {
        ttl: PLATFORM_AI_POLICY_DISPLAY_TTL_SECONDS,
        tags: [platformAiPolicyCacheTag(props.credentialId)],
      },
    )
  }

  async recordPlatformOptIn(props: {
    workspaceId: string
    actorUserId?: string | null
    credentialKind: AiPlatformCredentialKind
    provider: string
  }): Promise<void> {
    await dispatchAuditRecordSafely(
      {
        ...(props.actorUserId ? { userId: props.actorUserId } : {}),
        workspaceId: props.workspaceId,
        action: "update",
        detail: `switched ${props.credentialKind}:${props.provider} to the platform AI key and confirmed its use`,
      },
      "audit dispatch failed after platform AI opt-in",
    )
  }

  private assertConfirmed(accepted: unknown): void {
    if (accepted !== true) {
      throw new ChatbotXException(
        "Confirm that the platform key will be used to use it",
        "aiPlatformKeyNotConfirmed",
        422,
      )
    }
  }

  // ─── Runtime ──────────────────────────────────────────────────────────────

  async resolvePlatformLlmGrant(props: {
    workspaceId: string
    provider: AiPlatformAgentProvider
  }): Promise<
    | { ok: true; grant: PlatformLlmGrant }
    | { ok: false; reason: AiPlatformUnavailableReason }
  > {
    const resolved = await this.resolveGrant({
      workspaceId: props.workspaceId,
      slot: { kind: "agent", provider: props.provider },
    })
    if (!resolved.ok) {
      return resolved
    }
    return {
      ok: true,
      grant: sealPlatformGrant({
        credentialKind: "agent",
        admissionKind: "llm",
        workspaceId: props.workspaceId,
        ownerId: resolved.ownerId,
        credentialScope: resolved.credentialScope,
        credentialId: resolved.credentialId,
        credentialOwnerId: resolved.credentialOwnerId,
        isTenantWorkspace: resolved.isTenantWorkspace,
        provider: props.provider,
        apiKey: resolved.apiKey,
      }),
    }
  }

  async resolvePlatformRouterGrant(props: {
    workspaceId: string
    providerKind: AiPlatformRouterProvider
  }): Promise<
    | { ok: true; grant: PlatformRouterGrant }
    | { ok: false; reason: AiPlatformUnavailableReason }
  > {
    const resolved = await this.resolveGrant({
      workspaceId: props.workspaceId,
      slot: { kind: "router", provider: props.providerKind },
    })
    if (!resolved.ok) {
      return resolved
    }
    return {
      ok: true,
      grant: sealPlatformGrant({
        credentialKind: "router",
        admissionKind: "router",
        workspaceId: props.workspaceId,
        ownerId: resolved.ownerId,
        credentialScope: resolved.credentialScope,
        credentialId: resolved.credentialId,
        credentialOwnerId: resolved.credentialOwnerId,
        isTenantWorkspace: resolved.isTenantWorkspace,
        providerKind: props.providerKind,
        apiKey: resolved.apiKey,
      }),
    }
  }

  // ─── Admin ────────────────────────────────────────────────────────────────

  async listSettings(props: {
    userId: string | undefined
  }): Promise<AiPlatformCredentialAdminView[]> {
    const rows = props.userId
      ? await platformAiCredentialRepository.listForOwner({
          userId: props.userId,
        })
      : await platformAiCredentialRepository.listPlatform()
    const slots: Slot[] = [
      ...aiPlatformAgentProviders.options.map((provider) => ({
        kind: "agent" as const,
        provider,
      })),
      ...aiPlatformRouterProviders.options.map((provider) => ({
        kind: "router" as const,
        provider,
      })),
    ]
    const modelCounts =
      await platformAiModelPolicyRepository.countByCredentialIds({
        credentialIds: rows.map((row) => row.id),
      })
    return slots.map((slot) => {
      const row = rows.find(
        (candidate) =>
          candidate.kind === slot.kind && candidate.provider === slot.provider,
      )
      return {
        kind: slot.kind,
        provider: slot.provider,
        configured: Boolean(row),
        enabled: row?.enabled ?? false,
        updatedAt: row?.updatedAt ?? null,
        modelCount: row ? (modelCounts.get(row.id) ?? 0) : 0,
      }
    })
  }

  /**
   * The policy of the caller's own credential for one slot. The credential is
   * found by the server-resolved scope (`userId` undefined = platform key),
   * never by a client-sent id, so no scope can read another's policy.
   */
  async getPolicy(props: {
    kind: AiPlatformCredentialKind
    provider: AiPlatformCredentialProvider
    userId?: string
  }): Promise<AiPlatformPolicyAdminView> {
    const credential = await this.findExisting({
      userId: props.userId,
      kind: props.kind,
      provider: props.provider,
    })
    if (!credential) {
      return { configured: false, rows: [] }
    }
    return {
      configured: true,
      rows: await platformAiModelPolicyRepository.listForCredential({
        credentialId: credential.id,
      }),
    }
  }

  async saveProvider(props: {
    provider: AiPlatformAgentProvider
    input: AiPlatformSettingsInput
    actor: Actor
    userId?: string
  }): Promise<void> {
    const apiKey = props.input.apiKey?.trim()
    await this.saveSlot({
      slot: { kind: "agent", provider: props.provider },
      userId: props.userId,
      input: props.input,
      actor: props.actor,
      verifyNewKey: async () => {
        if (!apiKey) {
          return
        }
        const validation = await verifyAiProviderApiKey(props.provider, apiKey)
        if (validation === "invalid") {
          throw apiKeyInvalidException()
        }
      },
    })
  }

  async removeProvider(props: {
    provider: AiPlatformAgentProvider
    actor: Actor
    userId?: string
  }): Promise<void> {
    await this.removeSlot({
      slot: { kind: "agent", provider: props.provider },
      userId: props.userId,
      actor: props.actor,
    })
  }

  async saveRouter(props: {
    providerKind: AiPlatformRouterProvider
    input: AiRouterPlatformSettingsInput
    actor: Actor
    userId?: string
  }): Promise<void> {
    const apiKey = props.input.apiKey?.trim()
    await this.saveSlot({
      slot: { kind: "router", provider: props.providerKind },
      userId: props.userId,
      input: props.input,
      actor: props.actor,
      verifyNewKey: async (rows) => {
        if (!apiKey) {
          return
        }
        const model = rows.find(
          (row) => row.capability === "routerEvaluation",
        )?.model
        if (!model) {
          // A key with no evaluation model cannot be checked; the form asks for
          // one the same way it does when turning the key on.
          throw aiPlatformRequiredModelMissingException("routerEvaluation")
        }
        // Fixed provider endpoint (`endpoint: null`); no admission — this is
        // the admin checking a key, not a workspace evaluation.
        const result = await runDecisionConformanceTest({
          authorization: apiKey,
          endpoint: null,
          model,
          providerKind: props.providerKind,
        })
        if (result.status !== "passed") {
          throw apiKeyInvalidException()
        }
      },
    })
  }

  async removeRouter(props: {
    providerKind: AiPlatformRouterProvider
    actor: Actor
    userId?: string
  }): Promise<void> {
    await this.removeSlot({
      slot: { kind: "router", provider: props.providerKind },
      userId: props.userId,
      actor: props.actor,
    })
  }

  // ─── Internals ────────────────────────────────────────────────────────────

  private async modelsForState(
    state: SlotState,
  ): Promise<AiPlatformAvailableModel[]> {
    return state.ok
      ? await this.listAvailableModels({ credentialId: state.projection.id })
      : []
  }

  private readProjection(
    props: Slot & SlotScope,
  ): Promise<CredentialProjection> {
    const { userId, ...slot } = props
    const tag = aiPlatformCredentialCacheTag({ userId, ...slot })
    return withCache<CredentialProjection>(
      `${tag}:projection:v2`,
      async () => {
        const row = userId
          ? await platformAiCredentialRepository.findForOwner({
              userId,
              ...slot,
            })
          : await platformAiCredentialRepository.findPlatform(slot)
        if (!row) {
          return { exists: false }
        }
        return {
          exists: true,
          id: row.id,
          enabled: row.enabled,
          updatedAt: row.updatedAt.toISOString(),
        }
      },
      {
        tags: [tag],
        ttlFor: (projection) =>
          projection.exists ? undefined : MISSING_PROJECTION_TTL_SECONDS,
      },
    )
  }

  private toSlotState(
    scope: PlatformCredentialScope,
    projection: CredentialProjection,
  ): SlotState {
    if (!projection.exists) {
      return { ok: false, reason: "notConfigured" }
    }
    if (!projection.enabled) {
      return { ok: false, reason: "disabled" }
    }
    return { ok: true, scope, projection }
  }

  /**
   * The one scope whose row serves the workspace, whether or not it is
   * enabled. A workspace's own owner row decides alone — off or unreadable is
   * never a reason to try another; with no owner row only a root-tenant
   * workspace reaches the platform key.
   */
  private async pickScope(
    workspace: WorkspaceCredentialScope,
    slot: Slot,
  ): Promise<PlatformCredentialScope | undefined> {
    const ownerProjection = await this.readProjection({
      userId: workspace.credentialOwnerId,
      ...slot,
    })
    if (ownerProjection.exists) {
      return "owner"
    }
    if (workspace.isTenantWorkspace) {
      return
    }
    return (await this.readProjection(slot)).exists ? "platform" : undefined
  }

  /** Gate, then the scope that serves the workspace, then its switch. */
  private async resolveApplicableSlot(
    workspace: WorkspaceCredentialScope,
    slot: Slot,
  ): Promise<SlotState> {
    if (!isPlatformAiProvidersEnabled()) {
      return { ok: false, reason: "notConfigured" }
    }
    const scope = await this.pickScope(workspace, slot)
    if (!scope) {
      return { ok: false, reason: "notConfigured" }
    }
    return this.toSlotState(
      scope,
      await this.readProjection(
        scope === "owner"
          ? { userId: workspace.credentialOwnerId, ...slot }
          : slot,
      ),
    )
  }

  private async evaluateWorkspace(
    workspaceId: string,
  ): Promise<WorkspaceState> {
    // Cached by `workspaceService.find` (tag `workspaces:{id}`), cleared when a
    // deletion is scheduled or canceled — no per-call DB query.
    const workspace = await workspaceService.find({
      where: { id: workspaceId },
    })
    if (!workspace) {
      return { ok: false, reason: "notConfigured" }
    }
    if (workspace.scheduledDeletionAt || workspace.purgeStartedAt) {
      return { ok: false, reason: "workspaceDeleting" }
    }
    return {
      ok: true,
      ownerId: workspace.ownerId,
      isTenantWorkspace: workspace.tenantId !== ROOT_TENANT_ID,
      credentialOwnerId: await resolveCredentialOwnerIdForWorkspace(
        workspaceId,
        workspace,
      ),
    }
  }

  private async evaluateForWorkspace(props: {
    workspaceId: string
    slot: Slot
  }): Promise<SlotState> {
    if (!isPlatformAiProvidersEnabled()) {
      return { ok: false, reason: "notConfigured" }
    }
    const workspace = await this.evaluateWorkspace(props.workspaceId)
    if (!workspace.ok) {
      return { ok: false, reason: workspace.reason }
    }
    return await this.resolveApplicableSlot(workspace, props.slot)
  }

  private async assertAllowed(props: {
    workspaceId: string
    slot: Slot
  }): Promise<void> {
    assertPlatformAiProvidersEnabled()
    const state = await this.evaluateForWorkspace(props)
    if (!state.ok) {
      throw aiPlatformUnavailableException(state.reason)
    }
  }

  /** The fresh row of the scope the projection chose; ciphertext is never cached. */
  private async findFreshRow(props: {
    scope: PlatformCredentialScope
    workspace: WorkspaceCredentialScope
    slot: Slot
  }) {
    if (props.scope === "owner") {
      const row = await platformAiCredentialRepository.findForOwner({
        userId: props.workspace.credentialOwnerId,
        ...props.slot,
      })
      if (row) {
        return { scope: "owner" as const, row }
      }
      // Deleted between the cached read and now: a reseller's workspace has
      // nothing else to use, a root-tenant workspace falls to the platform key.
      if (props.workspace.isTenantWorkspace) {
        return
      }
    }
    const row = await platformAiCredentialRepository.findPlatform(props.slot)
    return row ? { scope: "platform" as const, row } : undefined
  }

  private async resolveGrant(props: {
    workspaceId: string
    slot: Slot
  }): Promise<
    | ({
        ok: true
        ownerId: string
        apiKey: string
        credentialScope: PlatformCredentialScope
        credentialId: string
      } & WorkspaceCredentialScope)
    | { ok: false; reason: AiPlatformUnavailableReason }
  > {
    let context: Partial<WorkspaceCredentialScope> = {}
    const fail = (
      reason: AiPlatformUnavailableReason,
      credentialScope?: PlatformCredentialScope,
    ) => {
      logger.warn(
        {
          workspaceId: props.workspaceId,
          credentialKind: props.slot.kind,
          provider: props.slot.provider,
          credentialScope,
          credentialOwnerId: context.credentialOwnerId,
          isTenantWorkspace: context.isTenantWorkspace,
          reason,
        },
        "Platform AI credential unavailable",
      )
      return { ok: false as const, reason }
    }

    // 1. Gate first: nothing is read or decrypted while it is off.
    if (!isPlatformAiProvidersEnabled()) {
      return fail("notConfigured")
    }
    // 2. Workspace (cached): owner for quota, credential owner and tenant flow.
    const workspace = await this.evaluateWorkspace(props.workspaceId)
    if (!workspace.ok) {
      return fail(workspace.reason)
    }
    context = workspace
    // 3. Which scope serves it (cached projections; the switch is read below
    //    from the fresh row).
    const scope = await this.pickScope(workspace, props.slot)
    if (!scope) {
      return fail("notConfigured")
    }
    // 4. The ciphertext is never cached: read the fresh row and decrypt in memory.
    const fresh = await this.findFreshRow({
      scope,
      workspace,
      slot: props.slot,
    })
    if (!fresh) {
      return fail("notConfigured", scope)
    }
    let apiKey: string
    try {
      apiKey = (
        await this.decryptSecret({
          slot: props.slot,
          userId:
            fresh.scope === "owner" ? workspace.credentialOwnerId : undefined,
          secret: fresh.row.secret,
        })
      ).apiKey
    } catch {
      return fail("credentialUnreadable", fresh.scope)
    }
    // 5. Admin switch, read from the fresh row so a disable takes effect now.
    if (!fresh.row.enabled) {
      return fail("disabled", fresh.scope)
    }
    return {
      ok: true,
      ownerId: workspace.ownerId,
      apiKey,
      credentialScope: fresh.scope,
      credentialId: fresh.row.id,
      credentialOwnerId: workspace.credentialOwnerId,
      isTenantWorkspace: workspace.isTenantWorkspace,
    }
  }

  private decryptSecret(props: {
    slot: Slot
    userId: string | undefined
    secret: CredentialEncrypted
  }) {
    return encryptUtils.decryptObject(
      props.secret,
      platformAiCredentialSecretSchema,
      platformAiCredentialAadFor({
        userId: props.userId ?? null,
        ...props.slot,
      }),
    )
  }

  private findExisting(props: Slot & SlotScope) {
    const { userId, ...slot } = props
    return userId
      ? platformAiCredentialRepository.findForOwner({ userId, ...slot })
      : platformAiCredentialRepository.findPlatform(slot)
  }

  /**
   * The policy sent with a key save: valid rows only for models the provider
   * supports, and — when the key is turned on — at least one row for the
   * capability its kind needs. Checked before the key is verified so a bad
   * save costs no provider call.
   */
  private parseKeyPolicy(
    slot: Slot,
    input: AiPlatformSettingsInput,
  ): PlatformAiPolicyRow[] {
    const parsed = platformAiPolicyRowsSchema.safeParse(input.rows)
    if (!parsed.success) {
      throw new ChatbotXException(
        "The model policy is invalid",
        "aiPlatformPolicyInvalid",
        422,
      )
    }
    const outside = parsed.data.find(
      (row) => !isPlatformAiPolicyAllowed(slot.provider, row),
    )
    if (outside) {
      throw new ChatbotXException(
        `The model ${outside.model} (${outside.capability}) is not supported for ${slot.provider}`,
        "aiPlatformPolicyInvalid",
        422,
      )
    }
    if (
      input.enabled &&
      !hasRequiredPlatformAiCapability(slot.kind, parsed.data)
    ) {
      throw aiPlatformRequiredModelMissingException(
        requiredPlatformAiCapabilityFor(slot.kind),
      )
    }
    return parsed.data
  }

  private async saveSlot(props: {
    slot: Slot
    userId: string | undefined
    input: AiPlatformSettingsInput
    actor: Actor
    verifyNewKey: (rows: PlatformAiPolicyRow[]) => Promise<void>
  }): Promise<void> {
    assertPlatformAiProvidersEnabled()
    // Defense in depth behind the action's check. Removing is deliberately not
    // gated: a reseller who lost the entitlement can still delete their key.
    if (props.userId && !(await canUseOwnCredentials(props.userId))) {
      throw new ChatbotXException("Unauthorized", "unauthorized", 403)
    }
    const rows = this.parseKeyPolicy(props.slot, props.input)
    const existing = await this.findExisting({
      userId: props.userId,
      ...props.slot,
    })
    const newKey = props.input.apiKey?.trim()
    let apiKey: string
    if (newKey) {
      await props.verifyNewKey(rows)
      apiKey = newKey
    } else {
      if (!existing) {
        throw apiKeyRequiredException()
      }
      // A blank key keeps the stored one; an unreadable one must be replaced.
      try {
        apiKey = (
          await this.decryptSecret({
            slot: props.slot,
            userId: props.userId,
            secret: existing.secret,
          })
        ).apiKey
      } catch {
        throw apiKeyRequiredException()
      }
    }

    const secret = await encryptUtils.encryptObject(
      platformAiCredentialSecretSchema.parse({ apiKey }),
      platformAiCredentialAadFor({
        userId: props.userId ?? null,
        ...props.slot,
      }),
    )
    const saved = await platformAiCredentialRepository.saveWithPolicy({
      userId: props.userId,
      ...props.slot,
      enabled: props.input.enabled,
      secret,
      rows,
    })
    // The policy gate caches the credential's switch too.
    await this.invalidateCacheTags([
      aiPlatformCredentialCacheTag({ userId: props.userId, ...props.slot }),
      platformAiPolicyCacheTag(saved.id),
    ])

    const changes = [
      `enabled: ${existing ? String(existing.enabled) : "none"} → ${String(props.input.enabled)}`,
      ...(newKey ? ["API key replaced"] : []),
      ...describePolicyDiff(saved.previous, rows),
    ]
    const detail = `updated the platform AI key for ${slotLabel(props.slot)}${ownerSuffix(props.userId)} (${changes.join(", ")})`
    logger.info(
      {
        actorUserId: props.actor.userId,
        ownerUserId: props.userId,
        ...props.slot,
        enabled: props.input.enabled,
        keyReplaced: Boolean(newKey),
        modelCount: rows.length,
      },
      "Platform AI credential saved",
    )
    await dispatchAuditRecordSafely(
      { userId: props.actor.userId, action: "update", detail },
      "audit dispatch failed after platform AI credential save",
    )
  }

  private async removeSlot(props: {
    slot: Slot
    userId: string | undefined
    actor: Actor
  }): Promise<void> {
    assertPlatformAiProvidersEnabled()
    const removedId = props.userId
      ? await platformAiCredentialRepository.removeForOwner({
          userId: props.userId,
          ...props.slot,
        })
      : await platformAiCredentialRepository.removePlatform(props.slot)
    // Its policy rows cascade with it; the gate cache must see it gone.
    await this.invalidateCacheTags([
      aiPlatformCredentialCacheTag({ userId: props.userId, ...props.slot }),
      ...(removedId ? [platformAiPolicyCacheTag(removedId)] : []),
    ])
    if (!removedId) {
      return
    }
    logger.info(
      {
        actorUserId: props.actor.userId,
        ownerUserId: props.userId,
        ...props.slot,
      },
      "Platform AI credential removed",
    )
    await dispatchAuditRecordSafely(
      {
        userId: props.actor.userId,
        action: "delete",
        detail: `removed the platform AI key for ${slotLabel(props.slot)}${ownerSuffix(props.userId)}`,
      },
      "audit dispatch failed after platform AI credential removal",
    )
  }
}

export const aiPlatformCredentialService = new AiPlatformCredentialService()

registerPlatformModelChecker((input) =>
  aiPlatformCredentialService.checkPlatformModelAllowed(input),
)
