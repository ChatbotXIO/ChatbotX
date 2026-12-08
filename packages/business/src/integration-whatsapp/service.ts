import {
  and,
  type DatabaseClient,
  eq,
  inArray,
} from "@chatbotx.io/database/client"
import {
  type ProviderAccountRouteScope,
  type ProviderAccountTarget,
  type RoutingRolesSnapshot,
  routingRolesSnapshotSchema,
  type WhatsappCallHoursSnapshot,
  type WhatsappRegistrationStatus,
} from "@chatbotx.io/database/partials"
import {
  integrationWhatsappRepository,
  LIVE_RUN_STATUSES,
  metaCapiEventRepository,
  whatsappSignupSessionRepository,
} from "@chatbotx.io/database/repositories"
import {
  coexistSyncRunModel,
  type IntegrationWhatsappRegistrationError,
  integrationWhatsappModel,
  whatsappCoexistStagingModel,
} from "@chatbotx.io/database/schema"
import type {
  IntegrationWhatsappModel,
  WhatsappSignupSessionModel,
} from "@chatbotx.io/database/types"
import { encryptedDataSchema, encryptUtils } from "@chatbotx.io/encryption"
import type { AuthValue, ChannelError } from "@chatbotx.io/sdk"
import { z } from "zod"
import { BaseService } from "../base.service"
import { recordRefreshedAuth } from "../connection/record-refreshed-auth"
import {
  connectionStateService,
  type DisconnectTransactionScope,
} from "../connection/state-service"
import { notFoundException } from "../errors"
import { externalAgentConnectorService } from "../external-agent-connector/service"
import { flowService } from "../flow/service"
import { resolveCredentialOwnerIdForWorkspace } from "../google-ads/owner"
import { logger } from "../logger"
import { createDatasetWithFallback } from "../meta-conversions/dataset-fallback"
import {
  metaConversionsService,
  resolveCapiScopeStateForChannel,
} from "../meta-conversions/service"
import { platformCredentialService } from "../platform-credential/service"
import { assertReferencable } from "../template/installed-resource.service"
import { withTemplateLockedTransaction } from "../template/template-resource-locks"
import { whatsappBusinessAccountService } from "../whatsapp-business-account/service"
import { workspaceService } from "../workspace/service"
import type { WhatsappAuthValue } from "./auth-schema"
import { whatsappAuthForCapiScopeSchema } from "./auth-schema"
import {
  type SetCoexistInput,
  type SetCoexistResult,
  setCoexist,
} from "./coexist"
import {
  type ConnectPhoneNumberInput,
  type ConnectPhoneNumberResult,
  connectPhoneNumber,
} from "./connect"

export {
  WHATSAPP_CAPI_SCOPE,
  WHATSAPP_CAPI_SCOPE_CACHE_TTL_MS,
  whatsappAuthForCapiScopeSchema,
} from "./auth-schema"
export {
  type SetCoexistInput,
  type SetCoexistResult,
  type SetCoexistTriggerSync,
  type SetCoexistTriggerSyncResult,
  WHATSAPP_COEXIST_SYNC_TYPES,
  type WhatsappCoexistSyncType,
} from "./coexist"
export type {
  ConnectPhoneNumberInput,
  ConnectPhoneNumberResult,
} from "./connect"

export type RegistrationStatus = WhatsappRegistrationStatus

export type RegistrationOutcome =
  | { status: "registered" }
  | { status: "pending_verification"; error?: ChannelError }
  | { status: "failed"; error: ChannelError }

type RecordRegistrationOutcomeInput = {
  id: string
  workspaceId: string
  outcome: RegistrationOutcome
}

/** The calling toggles stored on the number itself rather than on Meta. */
type CallSettingsValues = Partial<{
  callRecordingEnabled: boolean
  callRecordingRetentionDays: number
  callTranscriptionEnabled: boolean
  /**
   * Local mirrors of Meta's calling settings. Callers must write these only
   * after Meta has accepted the same change, so a number can never report
   * calling as on while Meta still has it off.
   */
  callingEnabled: boolean
  inboundCallsEnabled: boolean
  callHours: WhatsappCallHoursSnapshot | null
}>

type FindWorkspaceIntegrationInput = {
  id: string
  workspaceId: string
}

/** What the channel reports about this app's routing roles, before it is stamped. */
export type RoutingRolesProviderAnswer = Omit<RoutingRolesSnapshot, "checkedAt">

/** Primitives-only provider call — business does not depend on `@chatbotx.io/integration-whatsapp`. */
export type FetchRoutingRoles = (input: {
  accessToken: string
  version?: string
  phoneNumberId: string
}) => Promise<RoutingRolesProviderAnswer>

type RefreshCapiScopeCacheInput = FindWorkspaceIntegrationInput & {
  now?: Date
  maxAgeMs?: number
  checkScope: (params: {
    accessToken: string
    wabaId: string
  }) => Promise<boolean>
}

type ReplaceAuthInput = FindWorkspaceIntegrationInput & {
  auth: unknown
  hasCapiScope: boolean
  capiScopeCheckedAt?: Date
  tx?: DatabaseClient
}

type EnsureDatasetIdInput = FindWorkspaceIntegrationInput & {
  provision: (params: {
    wabaId: string
    /** WABA display name — turn into the dataset name so it is not "unknown". */
    wabaName: string
    accessToken: string
  }) => Promise<string>
}

// `isManual` is set only for manual token-entry connections; embedded-signup
// (OAuth) connections leave it undefined. It gates whether the agency System
// User has access to the WABA (see `resolveDatasetCreationTokens`).
const whatsappConnectionTypeSchema = z.object({
  metadata: z.object({ isManual: z.boolean().optional() }).optional(),
})

type ClaimVerificationCodeSlotInput = FindWorkspaceIntegrationInput & {
  cooldownSeconds: number
  now?: Date
}

type ReleaseVerificationCodeSlotInput = FindWorkspaceIntegrationInput & {
  claimedAt: Date
}

type VerificationCodeSlotClaim =
  | { status: "claimed"; requestedAt: Date }
  | {
      status: "cooldown"
      requestedAt: Date | null
      remainingSeconds: number
    }
  | { status: "not_found" }

type CreateSignupSessionInput = {
  userId: string
  ownerId: string
  workspaceId?: string | null
  wabaId: string
  businessId: string
  accessToken: string
  apiVersion: string
  candidatePhoneNumberIds: string[]
}

type FindActiveSignupSessionForUserInput = {
  id: string
  userId: string
  tx?: DatabaseClient
}

/**
 * A WhatsApp signup-session row with its access token decrypted. Exported so
 * callers (`apps/builder`'s connect action) can type the already-verified
 * session they thread through `prepareConnectInput` without re-deriving the
 * shape from `findActiveSignupSessionForUser`'s return type.
 */
export type WhatsappSignupSessionAuthorized = WhatsappSignupSessionModel & {
  accessToken: string
}

type RegistrationErrorOrigin = {
  userTitle?: string
  userMessage?: string
  fbtraceId?: string
}

function readRegistrationErrorOrigin(originError: unknown) {
  if (typeof originError !== "object" || originError === null) {
    return {}
  }

  const source = originError as Record<string, unknown>

  return {
    userTitle:
      typeof source.userTitle === "string" ? source.userTitle : undefined,
    userMessage:
      typeof source.userMessage === "string" ? source.userMessage : undefined,
    fbtraceId:
      typeof source.fbtraceId === "string" ? source.fbtraceId : undefined,
  } satisfies RegistrationErrorOrigin
}

const serializeRegistrationError = (
  error: ChannelError,
): IntegrationWhatsappRegistrationError => {
  const originError = readRegistrationErrorOrigin(error.getOriginError())

  return {
    code: error.code,
    subCode: error.subCode ?? null,
    message: error.message,
    ...(error.type === undefined ? {} : { type: error.type }),
    ...(originError.userTitle === undefined
      ? {}
      : { userTitle: originError.userTitle }),
    ...(originError.userMessage === undefined
      ? {}
      : { userMessage: originError.userMessage }),
    ...(originError.fbtraceId === undefined
      ? {}
      : { fbtraceId: originError.fbtraceId }),
    at: new Date().toISOString(),
  }
}

const buildRegistrationUpdate = (outcome: RegistrationOutcome) => {
  switch (outcome.status) {
    case "registered":
      return {
        registrationStatus: "registered" as const,
        registrationError: null,
      }
    case "pending_verification":
      return {
        registrationStatus: "pending_verification" as const,
        registrationError:
          outcome.error === undefined
            ? null
            : serializeRegistrationError(outcome.error),
      }
    case "failed":
      return {
        registrationStatus: "failed" as const,
        registrationError: serializeRegistrationError(outcome.error),
      }
    default: {
      const _exhaustive: never = outcome
      return _exhaustive
    }
  }
}

class IntegrationWhatsappService extends BaseService {
  findConnectedPhoneNumberIds(phoneNumberIds: string[]): Promise<Set<string>> {
    return integrationWhatsappRepository.findConnectedPhoneNumberIds(
      phoneNumberIds,
    )
  }

  async createSignupSession(
    input: CreateSignupSessionInput,
  ): Promise<WhatsappSignupSessionModel> {
    if (input.candidatePhoneNumberIds.length === 0) {
      throw new Error(
        "Cannot create a WhatsApp signup session without candidates",
      )
    }

    const encryptedAccessToken = await encryptUtils.encryptText(
      input.accessToken,
    )

    return whatsappSignupSessionRepository.createSignupSession({
      userId: input.userId,
      ownerId: input.ownerId,
      workspaceId: input.workspaceId,
      wabaId: input.wabaId,
      businessId: input.businessId,
      encryptedAccessToken,
      apiVersion: input.apiVersion,
      candidatePhoneNumberIds: input.candidatePhoneNumberIds,
    })
  }

  /**
   * Reads a pending phone-number selection without spending it, so the caller
   * can finish its provider calls before committing to the single use, then
   * decrypts the stored access token for it. Deliberately not ownerId-scoped
   * — see `whatsappSignupSessionRepository.findActiveSignupSessionForUser`.
   */
  async findActiveSignupSessionForUser(
    input: FindActiveSignupSessionForUserInput,
  ): Promise<WhatsappSignupSessionAuthorized | null> {
    const session =
      await whatsappSignupSessionRepository.findActiveSignupSessionForUser(
        input,
      )

    return session ? await this.withAccessToken(session) : null
  }

  purgeFinishedSignupSessions(input?: {
    now?: Date
    batchSize?: number
  }): Promise<number> {
    return whatsappSignupSessionRepository.purgeFinishedSignupSessions(input)
  }

  private async withAccessToken(
    session: WhatsappSignupSessionModel,
  ): Promise<WhatsappSignupSessionAuthorized> {
    const accessToken = await encryptUtils.decryptText(
      encryptedDataSchema.parse(session.encryptedAccessToken),
    )

    return { ...session, accessToken }
  }

  recordRegistrationOutcome(
    input: RecordRegistrationOutcomeInput,
  ): Promise<IntegrationWhatsappRegistrationError | null> {
    return integrationWhatsappRepository.updateRegistration({
      id: input.id,
      workspaceId: input.workspaceId,
      values: buildRegistrationUpdate(input.outcome),
    })
  }

  async listByWorkspaceId(workspaceId: string) {
    const integrations =
      await integrationWhatsappRepository.listByWorkspaceId(workspaceId)
    return await Promise.all(
      integrations.map(async (integration) => ({
        ...integration,
        ...(await resolveCapiScopeStateForChannel("whatsapp", integration)),
      })),
    )
  }

  listCoexistIds(workspaceId: string): Promise<string[]> {
    return integrationWhatsappRepository.listCoexistIdsByWorkspaceId(
      workspaceId,
    )
  }

  findByIdForWorkspace(
    input: FindWorkspaceIntegrationInput,
  ): Promise<IntegrationWhatsappModel | null> {
    return integrationWhatsappRepository.findByIdForWorkspace(input)
  }

  findWorkspaceIntegration(
    input: FindWorkspaceIntegrationInput,
  ): Promise<IntegrationWhatsappModel | null> {
    return integrationWhatsappRepository.findByIdForWorkspace(input)
  }

  findByInboxIdForWorkspaceOrNull(input: {
    inboxId: string
    workspaceId: string
  }): Promise<IntegrationWhatsappModel | null> {
    return integrationWhatsappRepository.findByInboxIdForWorkspace(input)
  }

  async findAuthByInboxIdForWorkspace(props: {
    inboxId: string
    workspaceId: string
  }): Promise<WhatsappAuthValue | null> {
    const integration =
      await integrationWhatsappRepository.findAuthByInboxIdForWorkspace(props)
    return (integration?.auth as WhatsappAuthValue | undefined) ?? null
  }

  /**
   * Resolves the WhatsApp integration owning an inbox, for the explicit
   * "Send Meta CAPI Event" action (Meta Conversions API). Mirrors the
   * messenger/instagram `findByInboxIdForWorkspace` contract — throws rather
   * than returning null so it composes with `metaConversionsService`'s
   * generic per-channel integration resolver.
   */
  async findByInboxIdForWorkspace(input: {
    inboxId: string
    workspaceId: string
  }): Promise<IntegrationWhatsappModel> {
    const integration =
      await integrationWhatsappRepository.findByInboxIdForWorkspace(input)

    if (!integration) {
      throw new Error("WhatsApp integration not found for workspace")
    }

    return integration
  }

  findAllForTokenRefresh() {
    return integrationWhatsappRepository.findAllForTokenRefresh()
  }

  findAllConnectedForWebhookSubscription() {
    return integrationWhatsappRepository.findAllConnectedForWebhookSubscription()
  }

  findForTokenRefreshByWorkspaceIds(workspaceIds: string[]) {
    return integrationWhatsappRepository.findForTokenRefreshByWorkspaceIds(
      workspaceIds,
    )
  }

  /**
   * Replace the stored OAuth credentials after a token refresh. Scoped by
   * workspace so a forged integration id can never touch another tenant's row.
   */
  async updateAuth(
    input: FindWorkspaceIntegrationInput & {
      auth: Record<string, unknown>
      /** Compare-and-set for the refresh cron; `false` when a reconnect won. */
      expectedAccessToken?: string
    },
  ): Promise<boolean> {
    const row = await integrationWhatsappRepository.updateAuth(input)
    if (!row) {
      if (!input.expectedAccessToken) {
        logger.warn(
          { integrationId: input.id, workspaceId: input.workspaceId },
          "Unable to update WhatsApp auth: integration not found",
        )
      }
      return false
    }
    await recordRefreshedAuth({
      workspaceId: input.workspaceId,
      provider: "whatsapp",
      sourceId: row.phoneNumberId,
      auth: input.auth as AuthValue,
    })
    return true
  }

  async markTokenRefreshError(props: {
    id: string
    workspaceId: string
    error: string
    isRevoked: boolean
  }): Promise<void> {
    const row = await integrationWhatsappRepository.markTokenRefreshError({
      id: props.id,
      workspaceId: props.workspaceId,
      error: props.error,
    })

    if (!row) {
      logger.warn(
        { integrationId: props.id, workspaceId: props.workspaceId },
        "Unable to mark WhatsApp token refresh error: integration not found",
      )
      return
    }

    if (props.isRevoked) {
      await connectionStateService.markUnhealthyByIdentifier({
        provider: "whatsapp",
        identifier: row.phoneNumberId,
        workspaceId: props.workspaceId,
        inboxId: row.inboxId,
        reason: "token_revoked",
      })
      return
    }

    await connectionStateService.markDegradedByIdentifier({
      provider: "whatsapp",
      identifier: row.phoneNumberId,
      workspaceId: props.workspaceId,
      reason: "refresh_failed",
    })
  }

  /**
   * No workspace scope — for the inbound manual-webhook handler, which only
   * knows the integration id from the URL.
   */
  findByIdUnscoped(id: string): Promise<IntegrationWhatsappModel | null> {
    return integrationWhatsappRepository.findByIdUnscoped(id)
  }

  /**
   * No workspace scope — for the inbound webhook-verification handler, which
   * has not yet resolved a workspace when it stamps `webhookVerifiedAt`.
   * `auth` is the row's current value; its other keys are kept as-is.
   */
  markWebhookVerified(
    id: string,
    auth: { metadata?: Record<string, unknown> } & Record<string, unknown>,
  ): Promise<void> {
    return integrationWhatsappRepository.updateAuthUnscoped(id, {
      ...auth,
      metadata: {
        ...auth.metadata,
        webhookVerifiedAt: new Date().toISOString(),
      },
    })
  }

  async refreshCapiScopeCache(
    input: RefreshCapiScopeCacheInput,
  ): Promise<IntegrationWhatsappModel | null> {
    const existing = await this.findWorkspaceIntegration(input)
    if (!existing) {
      return null
    }
    try {
      return await metaConversionsService.refreshCapiScopeCache({
        channel: "whatsapp",
        integration: existing,
        now: input.now,
        maxAgeMs: input.maxAgeMs,
        checkScope: async ({ accessToken, resourceId }) =>
          await input.checkScope({ accessToken, wabaId: resourceId }),
      })
    } catch {
      // This legacy public service has always treated a transient checker
      // failure as stale readiness rather than surfacing an exception.
      return existing
    }
  }

  async replaceAuth(
    input: ReplaceAuthInput,
  ): Promise<IntegrationWhatsappModel> {
    const existing = await this.findWorkspaceIntegration(input)
    if (!existing) {
      throw new Error("WhatsApp integration not found")
    }

    const auth = whatsappAuthForCapiScopeSchema.parse(input.auth)
    if (auth.metadata.wabaId !== existing.wabaId) {
      throw new Error(
        "Reconnect returned a different WhatsApp Business Account",
      )
    }

    const updated = await integrationWhatsappRepository.replaceAuth(
      {
        id: input.id,
        workspaceId: input.workspaceId,
        auth: input.auth,
        hasCapiScope: input.hasCapiScope,
        capiScopeCheckedAt: input.capiScopeCheckedAt ?? new Date(),
      },
      input.tx,
    )
    if (!updated) {
      throw new Error("WhatsApp integration not found")
    }
    await recordRefreshedAuth({
      workspaceId: input.workspaceId,
      provider: "whatsapp",
      sourceId: updated.phoneNumberId,
      auth: input.auth as AuthValue,
      tx: input.tx,
    })

    await this.audit("update", "re-authorized the WhatsApp Business Account")

    return updated
  }

  async ensureDatasetId(input: EnsureDatasetIdInput): Promise<string> {
    const existing = await this.findWorkspaceIntegration(input)
    if (!existing) {
      throw new Error("WhatsApp integration not found")
    }

    if (existing.datasetId) {
      return existing.datasetId
    }

    const auth = whatsappAuthForCapiScopeSchema.parse(existing.auth)
    const { primaryToken, fallbackToken } =
      await this.resolveDatasetCreationTokens({
        integration: existing,
        workspaceId: input.workspaceId,
        connectToken: auth.tokens.accessToken,
      })
    const datasetId = await createDatasetWithFallback({
      primaryToken,
      fallbackToken,
      create: (accessToken) =>
        input.provision({
          wabaId: existing.wabaId,
          wabaName: existing.name,
          accessToken,
        }),
    })

    const updated = await integrationWhatsappRepository.updateDatasetIdIfNull({
      id: input.id,
      workspaceId: input.workspaceId,
      datasetId,
    })
    if (updated?.datasetId) {
      return updated.datasetId
    }

    const reread = await this.findWorkspaceIntegration(input)
    if (reread?.datasetId) {
      return reread.datasetId
    }

    throw new Error("WhatsApp integration dataset id was not stored")
  }

  /**
   * The `primaryToken` used to CREATE a Meta CAPI dataset for a WhatsApp
   * integration, plus the `fallbackToken` to retry with when Meta rejects the
   * primary for authorization reasons (see `createDatasetWithFallback`).
   *
   * Embedded-signup (OAuth) connections had the agency System User added to
   * their WABA (`addSystemUser`), so the dataset is created with that
   * system-user token — Meta then attributes the dataset "Creator" to the
   * business, not the personal user who connected — falling back to the connect
   * token if that system user cannot create the dataset. Manual token-entry
   * connections have no such system user on their WABA, and owners without a
   * WhatsApp credential have no system-user token, so both use the connect token
   * with no fallback. Either way, provisioning never regresses.
   */
  async resolveDatasetCreationTokens(input: {
    integration: { auth: unknown }
    workspaceId: string
    connectToken: string
    tx?: DatabaseClient
  }): Promise<{ primaryToken: string; fallbackToken: string | null }> {
    const connection = whatsappConnectionTypeSchema.safeParse(
      input.integration.auth,
    )
    if (connection.success && connection.data.metadata?.isManual) {
      return { primaryToken: input.connectToken, fallbackToken: null }
    }

    const workspace = await workspaceService.findById({
      id: input.workspaceId,
      tx: input.tx,
    })
    const systemUserToken =
      await platformCredentialService.resolveWhatsappSystemUserToken({
        ownerId: await resolveCredentialOwnerIdForWorkspace(
          input.workspaceId,
          workspace,
        ),
        tx: input.tx,
      })
    if (!systemUserToken) {
      return { primaryToken: input.connectToken, fallbackToken: null }
    }

    return {
      primaryToken: systemUserToken,
      fallbackToken: input.connectToken,
    }
  }

  /**
   * Takes the right to ask Meta for a verification code, throttled to one
   * request per `cooldownSeconds`.
   *
   * The claim is taken before the provider call so concurrent requests cannot
   * both get through; release it with `releaseVerificationCodeSlot` when the
   * call fails, since no code was sent.
   */
  async claimVerificationCodeSlot(
    input: ClaimVerificationCodeSlotInput,
  ): Promise<VerificationCodeSlotClaim> {
    const now = input.now ?? new Date()
    const cooldownMs = input.cooldownSeconds * 1000

    const requestedAt =
      await integrationWhatsappRepository.claimVerificationCodeSlot({
        id: input.id,
        workspaceId: input.workspaceId,
        now,
        cutoff: new Date(now.getTime() - cooldownMs),
      })

    if (requestedAt) {
      return { status: "claimed", requestedAt }
    }

    const existing =
      await integrationWhatsappRepository.findVerificationCodeRequestedAt(input)

    if (!existing) {
      return { status: "not_found" }
    }

    // A slot released by a failed concurrent request leaves no timestamp
    // behind, so the cooldown is already over and the caller may retry now.
    const nextAllowedAt = existing.verificationCodeRequestedAt
      ? existing.verificationCodeRequestedAt.getTime() + cooldownMs
      : now.getTime()

    return {
      status: "cooldown",
      requestedAt: existing.verificationCodeRequestedAt ?? null,
      remainingSeconds: Math.max(
        0,
        Math.ceil((nextAllowedAt - now.getTime()) / 1000),
      ),
    }
  }

  /**
   * Gives back a slot whose provider call never sent a code, so a transient
   * failure does not lock the operator out for a full cooldown.
   *
   * Only the exact claim is withdrawn — if another request has since taken the
   * slot, that newer claim stands.
   */
  releaseVerificationCodeSlot(
    input: ReleaseVerificationCodeSlotInput,
  ): Promise<void> {
    return integrationWhatsappRepository.releaseVerificationCodeSlot(input)
  }

  /**
   * Persists a WhatsApp phone-number connect. See `./connect.ts` for the
   * full contract (per-number signup-session claim, one-shot workspace
   * bind, upsert).
   */
  connectPhoneNumber(
    input: ConnectPhoneNumberInput,
  ): Promise<ConnectPhoneNumberResult> {
    return connectPhoneNumber(input)
  }

  /**
   * Flips WhatsApp Coexistence on/off. See `./coexist.ts` for the full
   * contract (run creation, sequential state/history trigger, error
   * strings).
   */
  setCoexist(input: SetCoexistInput): Promise<SetCoexistResult> {
    return setCoexist(input)
  }

  /** Mark that the operator declined the coexist history-import prompt. */
  markHistoryDeclined(props: { id: string }): Promise<void> {
    return integrationWhatsappRepository.markHistoryDeclined(props)
  }

  /**
   * Everything one disconnect must abandon or delete, in a single
   * transaction. Sync history (importedCount / lastSyncedAt / …) is
   * deliberately preserved for audit and so a reconnect can resume from the
   * prior watermark; only ACTIVE runs are abandoned so the scheduler stops
   * trying to drive them forward against a now-missing integration.
   * `LIVE_RUN_STATUSES` includes `waiting`: a WhatsApp coexist run parked for
   * more Meta history must be abandoned here too, otherwise the scheduler
   * cannot revive it (its staging rows are deleted below) and it lingers
   * until the 24h history-window timeout closes it.
   */
  async disconnect(props: {
    integrationWhatsapp: IntegrationWhatsappModel
    ownerId: string
    workspaceId: string
    /** Joins the caller's transaction; omitted, one is opened and owned here. */
    tx?: DatabaseClient
    /** With `tx`: receives the quota release; the caller runs it after its commit. */
    pendingRelease?: DisconnectTransactionScope["pendingRelease"]
  }): Promise<void> {
    const { integrationWhatsapp, ownerId, workspaceId } = props

    await connectionStateService.runDisconnectInTransaction(
      props,
      async (tx, pendingRelease) => {
        await tx
          .update(coexistSyncRunModel)
          .set({
            status: "failed",
            finishedAt: new Date(),
            currentError: "Integration disconnected",
          })
          .where(
            and(
              eq(coexistSyncRunModel.integrationId, integrationWhatsapp.id),
              inArray(coexistSyncRunModel.status, LIVE_RUN_STATUSES),
            ),
          )

        await tx
          .delete(whatsappCoexistStagingModel)
          .where(
            eq(
              whatsappCoexistStagingModel.phoneNumberId,
              integrationWhatsapp.phoneNumberId,
            ),
          )

        // Polymorphic FK cleanup — no DB-level cascade for
        // MetaCapiEvent.integrationId; stale rows would keep occupying the
        // (workspaceId, channel, sourceKey) dedup slot after a reconnect.
        await metaCapiEventRepository.deleteByIntegration(
          {
            workspaceId,
            channel: "whatsapp",
            integrationId: integrationWhatsapp.id,
          },
          tx,
        )

        await tx
          .delete(integrationWhatsappModel)
          .where(eq(integrationWhatsappModel.id, integrationWhatsapp.id))

        // The Inbox row stays, so its external-agent tokens would keep
        // authenticating (and could no longer be revoked: their target is gone).
        await externalAgentConnectorService.deleteByInbox(
          integrationWhatsapp.inboxId,
          tx,
        )

        // The business-account credential outlives a single number, so it is only
        // dropped once this workspace has no other number on that account.
        await whatsappBusinessAccountService.deleteIfOrphaned({
          workspaceId,
          wabaId: integrationWhatsapp.wabaId,
          tx,
        })

        await connectionStateService.disconnectInbox({
          inboxId: integrationWhatsapp.inboxId,
          workspaceId,
          ownerId,
          tx,
          pendingRelease,
        })
      },
    )
  }

  /**
   * Persists the calling toggles stored locally rather than on Meta. The
   * transcription-requires-recording rule is enforced in the UPDATE itself
   * (not just validated), so two admins toggling concurrently can't end up
   * with transcription on and recording off.
   */
  async updateCallSettings(input: {
    id: string
    workspaceId: string
    values: CallSettingsValues
  }): Promise<void> {
    const { values } = input
    if (Object.keys(values).length === 0) {
      return
    }
    const enablesTranscriptionAlone =
      values.callTranscriptionEnabled === true &&
      values.callRecordingEnabled !== true
    const row = await integrationWhatsappRepository.updateCallSettings({
      id: input.id,
      workspaceId: input.workspaceId,
      values:
        values.callRecordingEnabled === false
          ? { ...values, callTranscriptionEnabled: false }
          : values,
      onlyWhileRecording: enablesTranscriptionAlone,
    })
    if (enablesTranscriptionAlone && !row) {
      throw new WhatsappCallTranscriptionRequiresRecordingError()
    }
  }

  /**
   * Turns Pix with redirect on or off for a number. Only a local send policy
   * (Meta has to onboard the business first), so nothing is called at Meta and
   * there is no cache to invalidate: the worker reads the integration row
   * uncached.
   */
  async updatePixRedirectEnabled(input: {
    id: string
    workspaceId: string
    enabled: boolean
  }): Promise<void> {
    const row =
      await integrationWhatsappRepository.updatePixRedirectEnabled(input)
    if (!row) {
      throw notFoundException("WhatsApp integration not found")
    }
  }

  /**
   * Sets (or clears) the flow that runs when Meta hands a conversation to this
   * app. A non-null flow must be an active flow of the same workspace, so
   * a flow id from another workspace can never be stored. Like
   * `updateCallSettings` there is no cache to invalidate: the worker reads the
   * integration row uncached.
   */
  async updateHandoverResumeFlow(input: {
    id: string
    workspaceId: string
    handoverResumeFlowId: string | null
  }): Promise<void> {
    const { id, workspaceId, handoverResumeFlowId } = input
    if (handoverResumeFlowId) {
      const flow = await flowService.findActiveById({
        id: handoverResumeFlowId,
        workspaceId,
      })
      if (!flow) {
        throw notFoundException("Handover flow not found")
      }
    }
    // The flow's lock is held until the reference commits, so an uninstall that
    // tombstoned it is seen (and this write refused) or sees this reference.
    const row = await withTemplateLockedTransaction(async (tx) => {
      if (handoverResumeFlowId) {
        await assertReferencable({
          workspaceId,
          parents: [{ kind: "flow", resourceId: handoverResumeFlowId }],
          tx,
        })
      }
      return await integrationWhatsappRepository.updateHandoverResumeFlow(
        { id, workspaceId, handoverResumeFlowId },
        tx,
      )
    })
    if (!row) {
      throw notFoundException("WhatsApp integration not found")
    }
  }

  /**
   * Asks the channel which Conversation Routing roles this app holds on the
   * number and stores the answer (`IntegrationWhatsapp.routingRoles`). The
   * provider call is injected with primitives, like `setCoexist`, so business
   * never depends on the WhatsApp integration package. A provider error
   * propagates and keeps the last stored snapshot.
   *
   * The snapshot is stamped when the lookup STARTS and stored only if nothing
   * newer landed meanwhile, so two syncs answered out of order (two admins,
   * the API and the UI) never leave the older Meta answer stored; the loser
   * returns what is stored.
   */
  async syncRoutingRoles(
    input: FindWorkspaceIntegrationInput & {
      fetchRoutingRoles: FetchRoutingRoles
      now?: Date
    },
  ): Promise<RoutingRolesSnapshot> {
    const { id, workspaceId } = input
    const checkedAt = (input.now ?? new Date()).toISOString()
    const integration =
      await integrationWhatsappRepository.findByIdForWorkspace({
        id,
        workspaceId,
      })
    if (!integration) {
      throw notFoundException("WhatsApp integration not found")
    }
    const auth = integration.auth as WhatsappAuthValue
    let answer: RoutingRolesProviderAnswer
    try {
      answer = await input.fetchRoutingRoles({
        accessToken: auth.tokens.accessToken,
        version: auth.version,
        phoneNumberId: integration.phoneNumberId,
      })
    } catch (error) {
      // Kept beside the last good snapshot: automatic take-back treats a
      // snapshot with a newer failure as not fresh and refreshes before acting.
      await integrationWhatsappRepository.markRoutingRolesSyncFailed({
        id,
        workspaceId,
        failedAt: checkedAt,
      })
      throw error
    }
    const snapshot: RoutingRolesSnapshot = { ...answer, checkedAt }
    const stored =
      await integrationWhatsappRepository.updateRoutingRolesIfNewer({
        id,
        workspaceId,
        routingRoles: snapshot,
      })
    if (stored) {
      return snapshot
    }
    // A newer sync won, or the number was disconnected while Meta answered.
    const current = await this.findRoutingRoles({ id, workspaceId })
    if (!current) {
      throw notFoundException("WhatsApp integration not found")
    }
    return current
  }

  /** The stored routing roles of an integration, `null` when never checked. */
  async findRoutingRoles(
    input: FindWorkspaceIntegrationInput,
  ): Promise<RoutingRolesSnapshot | null> {
    const integration =
      await integrationWhatsappRepository.findByIdForWorkspace(input)
    if (!integration) {
      throw notFoundException("WhatsApp integration not found")
    }
    return readRoutingRoles(integration.routingRoles)
  }

  /**
   * The stored routing roles of the number behind an inbox, `null` when the
   * inbox is not a WhatsApp number of the workspace or the roles were never
   * checked.
   */
  async findRoutingRolesByInbox(input: {
    inboxId: string
    workspaceId: string
  }): Promise<RoutingRolesSnapshot | null> {
    const integration =
      await integrationWhatsappRepository.findByInboxIdForWorkspace(input)
    return readRoutingRoles(integration?.routingRoles)
  }

  /**
   * What automatic take-back reads for the number behind an inbox: the stored
   * roles and whether a `2494191` suspended it. `null` when the inbox is not a
   * WhatsApp number of the workspace. One row read, no provider call.
   */
  async findAutoTakeStateByInbox(input: {
    inboxId: string
    workspaceId: string
  }): Promise<{
    routingRoles: RoutingRolesSnapshot | null
    autoTakeSuspendedAt: Date | null
  } | null> {
    const integration =
      await integrationWhatsappRepository.findByInboxIdForWorkspace(input)
    return integration
      ? {
          routingRoles: readRoutingRoles(integration.routingRoles),
          autoTakeSuspendedAt: integration.autoTakeSuspendedAt ?? null,
        }
      : null
  }

  /** Marks a failed roles check beside the last good snapshot of the number behind an inbox. */
  async markRoutingSyncFailedByInbox(input: {
    inboxId: string
    workspaceId: string
    failedAt: Date
  }): Promise<void> {
    const integration =
      await integrationWhatsappRepository.findByInboxIdForWorkspace(input)
    if (!integration) {
      return
    }
    await integrationWhatsappRepository.markRoutingRolesSyncFailed({
      id: integration.id,
      workspaceId: input.workspaceId,
      failedAt: input.failedAt.toISOString(),
    })
  }

  /** Suspends automatic take-back on the number behind an inbox (Meta refused a take: no `escalation`). */
  async suspendAutoTakeByInbox(input: {
    inboxId: string
    workspaceId: string
    suspendedAt: Date
  }): Promise<void> {
    const integration =
      await integrationWhatsappRepository.findByInboxIdForWorkspace(input)
    if (!integration) {
      return
    }
    await integrationWhatsappRepository.suspendAutoTake({
      id: integration.id,
      workspaceId: input.workspaceId,
      suspendedAt: input.suspendedAt,
    })
  }

  /**
   * One batch of the numbers a WABA-level provider event may act on, narrowed in
   * SQL to the route that delivered it. Page with `afterIntegrationId` until a
   * batch is shorter than `PROVIDER_ACCOUNT_TARGET_BATCH_SIZE`.
   */
  listAccountTargets(input: {
    wabaId: string
    scope: ProviderAccountRouteScope
    afterIntegrationId?: string
  }): Promise<ProviderAccountTarget[]> {
    return integrationWhatsappRepository.listAccountTargetsByWabaId(input)
  }
}

/** A stored snapshot, validated; a malformed or absent one reads as unknown. */
const readRoutingRoles = (value: unknown): RoutingRolesSnapshot | null => {
  const parsed = routingRolesSnapshotSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

/** Thrown when transcription is turned on for a number that does not record calls. */
export class WhatsappCallTranscriptionRequiresRecordingError extends Error {
  constructor() {
    super("whatsapp-call-transcription-requires-recording")
    this.name = "WhatsappCallTranscriptionRequiresRecordingError"
  }
}

export const integrationWhatsappService = new IntegrationWhatsappService()
