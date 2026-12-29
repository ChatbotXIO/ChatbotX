import type { EncryptedData } from "@chatbotx.io/encryption"
import { accessTokenMatches } from "../../auth-cas"
import {
  and,
  type DatabaseClient,
  db,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from "../../client"
import {
  type ConnectionStatusState,
  inboxStatuses,
  type MetaCapiConnectionMethod,
  PROVIDER_ACCOUNT_TARGET_BATCH_SIZE,
  type ProviderAccountRouteScope,
  type ProviderAccountTarget,
  ROOT_TENANT_ID,
  type RoutingRolesSnapshot,
  threadControlRoles,
  type WhatsappCallHoursSnapshot,
} from "../../partials"
import {
  connectionModel,
  type IntegrationWhatsappRegistrationError,
  inboxModel,
  integrationWhatsappModel,
  platformCredentialModel,
  tenantModel,
  workspaceModel,
} from "../../schema"
import type { IntegrationWhatsappModel } from "../../types"
import { metaCapiDestinationRepository } from "../meta-capi-destination"
import {
  capiConnectValues,
  capiDisconnectValues,
  capiReconnectedValues,
} from "../meta-capi-destination/setup-values"

type WorkspaceIntegrationRef = {
  id: string
  workspaceId: string
}

export type IntegrationWhatsappClientResource = Pick<
  IntegrationWhatsappModel,
  | "id"
  | "name"
  | "inboxId"
  | "displayPhoneNumber"
  | "tokenRefreshError"
  | "phoneNumberId"
  | "wabaId"
  | "hasCapiScope"
  | "capiScopeCheckedAt"
  | "datasetId"
  | "workspaceId"
  | "createdAt"
  | "isCoexist"
> & {
  /** Connected with the owner's own system-user token and Meta app, not through Embedded Signup. */
  isManual: boolean
  inbox?: {
    id: string
    name: string
    /** Lifecycle state; absent for rows predating the Connection backfill. */
    connection?: ConnectionStatusState | null
  } | null
}

export type ManualWhatsappWebhookSetup = {
  id: string
  webhookUrl: string | null
  verifyToken: string | null
  /** The owner's Meta app secret is stored, so incoming webhooks are signature-verified. */
  hasAppSecret: boolean
}

type UpdateWhatsappRegistrationInput = WorkspaceIntegrationRef & {
  values: Pick<
    typeof integrationWhatsappModel.$inferInsert,
    "registrationStatus" | "registrationError"
  >
}

type ReplaceWhatsappAuthInput = WorkspaceIntegrationRef & {
  auth: typeof integrationWhatsappModel.$inferInsert.auth
  hasCapiScope: boolean
  capiScopeCheckedAt: Date
}

type UpdateWhatsappCapiScopeCacheInput = WorkspaceIntegrationRef & {
  hasCapiScope: boolean
  // Nullable so the send-path CAS restore (metaConversionsService, meta-conversions
  // send path) can put back a never-checked (null) prior value on a failed refresh.
  capiScopeCheckedAt: Date | null
  expectedCapiScopeCheckedAt: Date | null
}

type ClaimWhatsappCapiScopeCacheRefreshInput = WorkspaceIntegrationRef & {
  capiScopeCheckedAt: Date
  expectedCapiScopeCheckedAt: Date | null
}

type ClaimVerificationCodeSlotInput = WorkspaceIntegrationRef & {
  /** Timestamp written on the row, and the identity of this claim. */
  now: Date
  /** A claim is available once the previous one is older than this. */
  cutoff: Date
}

type ReleaseVerificationCodeSlotInput = WorkspaceIntegrationRef & {
  claimedAt: Date
}

type UpdateDatasetIdIfNullInput = WorkspaceIntegrationRef & {
  datasetId: string
}

type UpdateCapiTestEventCodeInput = WorkspaceIntegrationRef & {
  capiTestEventCode: string | null
}

type UpdateCallSettingsInput = WorkspaceIntegrationRef & {
  values: Partial<{
    callRecordingEnabled: boolean
    callRecordingRetentionDays: number
    callTranscriptionEnabled: boolean
    /** Mirrors of Meta's calling settings — written only once Meta accepts. */
    callingEnabled: boolean
    inboundCallsEnabled: boolean
    callHours: WhatsappCallHoursSnapshot | null
  }>
  /**
   * Match the number only while it records calls. The recording check and
   * the write are then one statement, so a concurrent "recording off" can
   * never be overtaken by a "transcription on" that read the old value.
   */
  onlyWhileRecording?: boolean
}

const workspaceIntegrationFilter = (input: WorkspaceIntegrationRef) =>
  and(
    eq(integrationWhatsappModel.id, input.id),
    eq(integrationWhatsappModel.workspaceId, input.workspaceId),
  )

/**
 * Compare-and-swap guard for the CAPI scope cache: matches the integration only
 * while its `capiScopeCheckedAt` still equals the value the caller read. Shared
 * by the claim and the write-back so both sides use identical optimistic-lock
 * semantics (`IS NOT DISTINCT FROM` also matches the initial NULL).
 */
const capiScopeCasFilter = (
  input: WorkspaceIntegrationRef & { expectedCapiScopeCheckedAt: Date | null },
) =>
  and(
    workspaceIntegrationFilter(input),
    sql`${integrationWhatsappModel.capiScopeCheckedAt} IS NOT DISTINCT FROM ${input.expectedCapiScopeCheckedAt}`,
  )

/**
 * Connected with the owner's own system-user token and Meta app rather than
 * through Embedded Signup (`auth.metadata.isManual`).
 */
const isManualWhatsappAuth = (auth: SQLWrapper): SQL<boolean> =>
  sql<boolean>`COALESCE(${auth} #>> '{metadata,isManual}', 'false') = 'true'`

type ProviderAccountScopeSql = {
  credentialOwnerId: SQL
  isManualIntegration: SQL
}

/**
 * Whether a number connected through the provider app `appId`: the app id its
 * auth stored at connect time. Numbers that predate that field have none, so
 * they match only when `legacyFallback` holds.
 */
const connectedThroughApp = (
  appId: string,
  legacyFallback: SQL,
): SQL | undefined =>
  or(
    sql`${integrationWhatsappModel.auth} ->> 'clientId' = ${appId}`,
    and(
      sql`(${integrationWhatsappModel.auth} ->> 'clientId') IS NULL`,
      legacyFallback,
    ),
  )

/** The `WHERE` fragment that restricts a WABA's numbers to what `scope` may act on. */
const providerAccountScopeFilter = (
  scope: ProviderAccountRouteScope,
  { credentialOwnerId, isManualIntegration }: ProviderAccountScopeSql,
): SQL | undefined => {
  switch (scope.kind) {
    case "manualIntegration":
      return and(
        eq(integrationWhatsappModel.id, scope.integrationId),
        eq(integrationWhatsappModel.workspaceId, scope.workspaceId),
      )
    case "credentialOwner":
      return and(
        sql`${credentialOwnerId} = ${scope.ownerId}`,
        sql`NOT (${isManualIntegration})`,
        connectedThroughApp(scope.appId, sql`TRUE`),
      )
    case "platform":
      return and(
        sql`NOT (${isManualIntegration})`,
        connectedThroughApp(
          scope.appId,
          sql`NOT EXISTS (SELECT 1 FROM ${platformCredentialModel} WHERE ${platformCredentialModel.userId} = ${credentialOwnerId} AND ${platformCredentialModel.type} = 'whatsapp' AND ${platformCredentialModel.usePlatformCredential} = false)`,
        ),
      )
    default: {
      const _exhaustive: never = scope
      return _exhaustive
    }
  }
}

class IntegrationWhatsappRepository {
  /** Whether the inbox is the one connected to this phone number id. */
  async isPhoneNumberOfInbox(
    inboxId: string,
    phoneNumberId: string,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ id: integrationWhatsappModel.id })
      .from(integrationWhatsappModel)
      .where(
        and(
          eq(integrationWhatsappModel.inboxId, inboxId),
          eq(integrationWhatsappModel.phoneNumberId, phoneNumberId),
        ),
      )
      .limit(1)
    return Boolean(row)
  }

  async findConnectedPhoneNumberIds(
    phoneNumberIds: string[],
    tx: DatabaseClient = db,
  ): Promise<Set<string>> {
    if (phoneNumberIds.length === 0) {
      return new Set()
    }

    const rows = await tx
      .select({ phoneNumberId: integrationWhatsappModel.phoneNumberId })
      .from(integrationWhatsappModel)
      .where(inArray(integrationWhatsappModel.phoneNumberId, phoneNumberIds))

    return new Set(rows.map((row) => row.phoneNumberId))
  }

  findAllForTokenRefresh(tx: DatabaseClient = db) {
    return tx
      .select({
        id: integrationWhatsappModel.id,
        workspaceId: integrationWhatsappModel.workspaceId,
        wabaId: integrationWhatsappModel.wabaId,
        auth: integrationWhatsappModel.auth,
      })
      .from(integrationWhatsappModel)
  }

  /**
   * Integrations whose inbox is still connected — the rows a webhook
   * re-subscription may act on (a disconnected inbox has had its subscription
   * removed on purpose).
   */
  findAllConnectedForWebhookSubscription(tx: DatabaseClient = db) {
    return tx
      .select({
        id: integrationWhatsappModel.id,
        workspaceId: integrationWhatsappModel.workspaceId,
        wabaId: integrationWhatsappModel.wabaId,
        auth: integrationWhatsappModel.auth,
      })
      .from(integrationWhatsappModel)
      .innerJoin(
        inboxModel,
        eq(inboxModel.id, integrationWhatsappModel.inboxId),
      )
      .where(eq(inboxModel.status, inboxStatuses.enum.connected))
  }

  findForTokenRefreshByWorkspaceIds(
    workspaceIds: string[],
    tx: DatabaseClient = db,
  ) {
    if (workspaceIds.length === 0) {
      return Promise.resolve([])
    }
    return tx
      .select({
        id: integrationWhatsappModel.id,
        workspaceId: integrationWhatsappModel.workspaceId,
        auth: integrationWhatsappModel.auth,
      })
      .from(integrationWhatsappModel)
      .where(inArray(integrationWhatsappModel.workspaceId, workspaceIds))
  }

  async findByIdForWorkspace(
    input: WorkspaceIntegrationRef,
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .select()
      .from(integrationWhatsappModel)
      .where(workspaceIntegrationFilter(input))
      .limit(1)

    return row ?? null
  }

  /**
   * No workspace scope — for inbound webhook handlers that only know the
   * integration id from the URL.
   */
  async findByIdUnscoped(
    id: string,
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .select()
      .from(integrationWhatsappModel)
      .where(eq(integrationWhatsappModel.id, id))
      .limit(1)

    return row ?? null
  }

  /**
   * Replace the stored OAuth credentials after a token refresh. Scoped by
   * workspace so a forged integration id can never touch another tenant's row.
   */
  async updateAuth(
    input: WorkspaceIntegrationRef & {
      auth: Record<string, unknown>
      /** Compare-and-set: write only while the stored access token is this one. */
      expectedAccessToken?: string
    },
    tx: DatabaseClient = db,
  ): Promise<{ phoneNumberId: string } | undefined> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({ auth: input.auth, tokenRefreshError: null })
      .where(
        and(
          workspaceIntegrationFilter(input),
          input.expectedAccessToken
            ? accessTokenMatches(
                integrationWhatsappModel.auth,
                input.expectedAccessToken,
              )
            : undefined,
        ),
      )
      .returning({ phoneNumberId: integrationWhatsappModel.phoneNumberId })

    return row
  }

  async markTokenRefreshError(
    input: WorkspaceIntegrationRef & { error: string },
    tx: DatabaseClient = db,
  ): Promise<{ phoneNumberId: string; inboxId: string } | undefined> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({ tokenRefreshError: input.error })
      .where(workspaceIntegrationFilter(input))
      .returning({
        phoneNumberId: integrationWhatsappModel.phoneNumberId,
        inboxId: integrationWhatsappModel.inboxId,
      })

    return row
  }

  /**
   * No workspace scope — called from the inbound webhook-verification handler
   * before a workspace context is resolved.
   */
  async updateAuthUnscoped(
    id: string,
    auth: Record<string, unknown>,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(integrationWhatsappModel)
      .set({ auth })
      .where(eq(integrationWhatsappModel.id, id))
  }

  /**
   * Resolves the WhatsApp integration that owns a given `Inbox.id`. Ads
   * conversion trigger hook points (tag applied, keyword matched, contact
   * replied) only have the inbox/contactInbox in scope, not the integration
   * id the job data requires — this is how they get it.
   */
  async findWorkspaceIntegrationByInboxId(
    input: { workspaceId: string; inboxId: string },
    tx: DatabaseClient = db,
  ): Promise<{ id: string; wabaId: string } | null> {
    const [row] = await tx
      .select({
        id: integrationWhatsappModel.id,
        wabaId: integrationWhatsappModel.wabaId,
      })
      .from(integrationWhatsappModel)
      .where(
        and(
          eq(integrationWhatsappModel.inboxId, input.inboxId),
          eq(integrationWhatsappModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)

    return row ?? null
  }

  async findAuthByInboxIdForWorkspace(
    input: { workspaceId: string; inboxId: string },
    tx: DatabaseClient = db,
  ): Promise<Pick<IntegrationWhatsappModel, "auth"> | null> {
    const [row] = await tx
      .select({ auth: integrationWhatsappModel.auth })
      .from(integrationWhatsappModel)
      .where(
        and(
          eq(integrationWhatsappModel.inboxId, input.inboxId),
          eq(integrationWhatsappModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)

    return row ?? null
  }

  /**
   * Same lookup as `findWorkspaceIntegrationByInboxId` but returns the full
   * row. Used by the explicit "Send Meta CAPI Event" action (Meta Conversions
   * API), which needs `auth`/`hasCapiScope`/`datasetId` and not just the id
   * pair — a separate method so the existing partial-column query and its
   * callers are untouched.
   */
  async findByInboxIdForWorkspace(
    input: { workspaceId: string; inboxId: string },
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .select()
      .from(integrationWhatsappModel)
      .where(
        and(
          eq(integrationWhatsappModel.inboxId, input.inboxId),
          eq(integrationWhatsappModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)

    return row ?? null
  }

  /**
   * Records that the user declined chat-history sharing in the WhatsApp
   * Business app. Terminal for coexist history on this number — Meta will
   * never push it — so the UI hides the retry CTA.
   */
  async markHistoryDeclined(
    input: { id: string },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(integrationWhatsappModel)
      .set({ historyDeclined: true, updatedAt: new Date() })
      .where(eq(integrationWhatsappModel.id, input.id))
  }

  /**
   * One batch of the numbers registered under a WABA that `scope` may act on,
   * each with its `Connection`, in one indexed read
   * (`IntegrationWhatsapp_wabaId_idx`, joined on the unique
   * `Connection.inboxId`). The scope is applied in SQL, before the limit, and
   * rows are keyset-paged by integration id: pass the last id of the previous
   * batch as `afterIntegrationId` until a batch comes back shorter than
   * {@link PROVIDER_ACCOUNT_TARGET_BATCH_SIZE}.
   */
  async listAccountTargetsByWabaId(
    input: {
      wabaId: string
      scope: ProviderAccountRouteScope
      afterIntegrationId?: string
    },
    tx: DatabaseClient = db,
  ): Promise<ProviderAccountTarget[]> {
    // Worker-safe mirror of `resolveCredentialOwnerIdForWorkspace`: the
    // tenant's owner for a reseller tenant, else the workspace's own owner.
    const credentialOwnerId = sql`CASE WHEN ${workspaceModel.tenantId} <> ${ROOT_TENANT_ID} THEN COALESCE(${tenantModel.ownerId}, ${workspaceModel.ownerId}) ELSE ${workspaceModel.ownerId} END`

    return await tx
      .select({
        integrationId: integrationWhatsappModel.id,
        workspaceId: integrationWhatsappModel.workspaceId,
        workspaceOwnerId: workspaceModel.ownerId,
        inboxId: integrationWhatsappModel.inboxId,
        connectionId: connectionModel.id,
      })
      .from(integrationWhatsappModel)
      .innerJoin(
        workspaceModel,
        eq(workspaceModel.id, integrationWhatsappModel.workspaceId),
      )
      .leftJoin(tenantModel, eq(tenantModel.id, workspaceModel.tenantId))
      .leftJoin(
        connectionModel,
        eq(connectionModel.inboxId, integrationWhatsappModel.inboxId),
      )
      .where(
        and(
          eq(integrationWhatsappModel.wabaId, input.wabaId),
          input.afterIntegrationId
            ? gt(integrationWhatsappModel.id, input.afterIntegrationId)
            : undefined,
          providerAccountScopeFilter(input.scope, {
            credentialOwnerId,
            isManualIntegration: isManualWhatsappAuth(
              integrationWhatsappModel.auth,
            ),
          }),
        ),
      )
      .orderBy(integrationWhatsappModel.id)
      .limit(PROVIDER_ACCOUNT_TARGET_BATCH_SIZE)
  }

  async findByPhoneNumberId(
    input: { phoneNumberId: string; wabaId?: string },
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .select()
      .from(integrationWhatsappModel)
      .where(
        and(
          eq(integrationWhatsappModel.phoneNumberId, input.phoneNumberId),
          input.wabaId
            ? eq(integrationWhatsappModel.wabaId, input.wabaId)
            : undefined,
        ),
      )
      .limit(1)

    return row ?? null
  }

  /**
   * The WhatsApp numbers whose display phone, ignoring punctuation, equals
   * `digits`. `displayPhoneNumber` is free-form and not unique, so this can
   * return several rows (at most two are fetched: enough to tell "ambiguous").
   * Empty `digits` never match — legacy rows default the column to `""`.
   */
  async listByDisplayPhoneDigits(
    input: { workspaceId: string; digits: string },
    tx: DatabaseClient = db,
  ): Promise<{ id: string; inboxId: string }[]> {
    if (input.digits.length === 0) {
      return []
    }
    return await tx
      .select({
        id: integrationWhatsappModel.id,
        inboxId: integrationWhatsappModel.inboxId,
      })
      .from(integrationWhatsappModel)
      .where(
        and(
          eq(integrationWhatsappModel.workspaceId, input.workspaceId),
          sql`regexp_replace(${integrationWhatsappModel.displayPhoneNumber}, '\\D', '', 'g') = ${input.digits}`,
        ),
      )
      .limit(2)
  }

  listByWorkspaceId(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<
    (IntegrationWhatsappModel & {
      inbox?: { id: string; name: string } | null
    })[]
  > {
    return tx.query.integrationWhatsappModel.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "asc" },
      with: {
        inbox: {
          columns: {
            id: true,
            name: true,
          },
        },
      },
    })
  }

  listClientResourcesByWorkspaceId(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappClientResource[]> {
    return tx.query.integrationWhatsappModel.findMany({
      columns: {
        id: true,
        name: true,
        inboxId: true,
        displayPhoneNumber: true,
        tokenRefreshError: true,
        phoneNumberId: true,
        wabaId: true,
        hasCapiScope: true,
        capiScopeCheckedAt: true,
        datasetId: true,
        workspaceId: true,
        createdAt: true,
        isCoexist: true,
      },
      extras: {
        isManual: (table) => isManualWhatsappAuth(table.auth).as("isManual"),
      },
      where: { workspaceId },
      orderBy: { createdAt: "asc" },
      with: {
        inbox: {
          columns: { id: true, name: true },
          with: {
            connection: { columns: { status: true, statusReason: true } },
          },
        },
      },
    })
  }

  /**
   * The webhook values a manually connected number's owner enters in their own
   * Meta app, for the settings sheet only (the verify token is a secret: never
   * add it to a public or client-wide resource). Manual numbers only.
   */
  async listManualWebhookSetupsByWorkspaceId(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<ManualWhatsappWebhookSetup[]> {
    return await tx
      .select({
        id: integrationWhatsappModel.id,
        webhookUrl: sql<
          string | null
        >`${integrationWhatsappModel.auth} #>> '{metadata,webhookUrl}'`,
        verifyToken: sql<
          string | null
        >`${integrationWhatsappModel.auth} ->> 'verifyToken'`,
        hasAppSecret: sql<boolean>`COALESCE(${integrationWhatsappModel.auth} ->> 'clientSecret', '') <> ''`,
      })
      .from(integrationWhatsappModel)
      .where(
        and(
          eq(integrationWhatsappModel.workspaceId, workspaceId),
          isManualWhatsappAuth(integrationWhatsappModel.auth),
        ),
      )
  }

  async findVerificationCodeRequestedAt(
    input: WorkspaceIntegrationRef,
    tx: DatabaseClient = db,
  ): Promise<{ verificationCodeRequestedAt: Date | null } | null> {
    const [row] = await tx
      .select({
        verificationCodeRequestedAt:
          integrationWhatsappModel.verificationCodeRequestedAt,
      })
      .from(integrationWhatsappModel)
      .where(workspaceIntegrationFilter(input))
      .limit(1)

    return row ?? null
  }

  async updateRegistration(
    input: UpdateWhatsappRegistrationInput,
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappRegistrationError | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set(input.values)
      .where(workspaceIntegrationFilter(input))
      .returning({
        registrationError: integrationWhatsappModel.registrationError,
      })

    return row?.registrationError ?? null
  }

  async updateCapiScopeCache(
    input: UpdateWhatsappCapiScopeCacheInput,
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({
        hasCapiScope: input.hasCapiScope,
        capiScopeCheckedAt: input.capiScopeCheckedAt,
      })
      .where(capiScopeCasFilter(input))
      .returning()

    return row ?? this.findByIdForWorkspace(input, tx)
  }

  async claimCapiScopeCacheRefresh(
    input: ClaimWhatsappCapiScopeCacheRefreshInput,
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({
        capiScopeCheckedAt: input.capiScopeCheckedAt,
      })
      .where(capiScopeCasFilter(input))
      .returning()

    return row ?? null
  }

  async replaceAuth(
    input: ReplaceWhatsappAuthInput,
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({
        auth: input.auth,
        hasCapiScope: input.hasCapiScope,
        capiScopeCheckedAt: input.capiScopeCheckedAt,
        // A new token ends the last refresh failure, so the banner clears.
        tokenRefreshError: null,
      })
      .where(workspaceIntegrationFilter(input))
      .returning()

    return row ?? null
  }

  async updateDatasetIdIfNull(
    input: UpdateDatasetIdIfNullInput,
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({ datasetId: input.datasetId })
      .where(
        and(
          workspaceIntegrationFilter(input),
          isNull(integrationWhatsappModel.datasetId),
        ),
      )
      .returning()

    return row ?? null
  }

  /**
   * Unconditional write — a user-entered dataset id must be able to
   * overwrite one that was auto-provisioned by the lazy send-path.
   */
  async updateDatasetId(
    input: UpdateDatasetIdIfNullInput,
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({ datasetId: input.datasetId })
      .where(workspaceIntegrationFilter(input))
      .returning()

    return row ?? null
  }

  async updateCapiTestEventCode(
    input: UpdateCapiTestEventCodeInput,
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({ capiTestEventCode: input.capiTestEventCode })
      .where(workspaceIntegrationFilter(input))
      .returning()

    return row ?? null
  }

  /**
   * Custom connection: writes dataset id, encrypted token, and clears the
   * disconnect flag in one atomic update — mirrors
   * `integrationMessengerRepository.connectCustomCapi`.
   */
  async connectCustomCapi(
    input: WorkspaceIntegrationRef & {
      datasetId: string
      capiAccessToken: EncryptedData
      /** The member who connected it; null for a token caller. */
      capiSettingsUpdatedById: string | null
      capiConnectionMethod: MetaCapiConnectionMethod
    },
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set(capiConnectValues(input))
      .where(workspaceIntegrationFilter(input))
      .returning()

    return row ?? null
  }

  /**
   * Takes the destination's exclusive advisory lock first (see
   * `metaCapiDestinationRepository.lockForCreate`), so the UPDATE waits for
   * every event insert in flight and none starts between it and its commit.
   */
  async setCapiDisconnectedAt(
    input: WorkspaceIntegrationRef & { capiDisconnectedAt: Date },
    client: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    return await client.transaction(async (tx) => {
      await metaCapiDestinationRepository.lockExclusive(
        {
          channel: "whatsapp",
          workspaceId: input.workspaceId,
          integrationId: input.id,
        },
        tx,
      )
      const [row] = await tx
        .update(integrationWhatsappModel)
        .set(capiDisconnectValues(input.capiDisconnectedAt))
        .where(workspaceIntegrationFilter(input))
        .returning()

      return row ?? null
    })
  }

  async clearCapiDisconnectedAt(
    input: WorkspaceIntegrationRef,
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set(capiReconnectedValues)
      .where(workspaceIntegrationFilter(input))
      .returning()

    return row ?? null
  }

  /**
   * Conditionally stamps the request time, which is what rate-limits outbound
   * verification-code requests: concurrent callers contend on the same row and
   * only the one whose UPDATE matches gets a timestamp back.
   */
  async claimVerificationCodeSlot(
    input: ClaimVerificationCodeSlotInput,
    tx: DatabaseClient = db,
  ): Promise<Date | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({ verificationCodeRequestedAt: input.now })
      .where(
        and(
          workspaceIntegrationFilter(input),
          or(
            isNull(integrationWhatsappModel.verificationCodeRequestedAt),
            lt(
              integrationWhatsappModel.verificationCodeRequestedAt,
              input.cutoff,
            ),
          ),
        ),
      )
      .returning({
        requestedAt: integrationWhatsappModel.verificationCodeRequestedAt,
      })

    return row?.requestedAt ?? null
  }

  /**
   * Withdraws a claim by comparing against the exact timestamp it wrote, so a
   * slow release can never wipe out a newer claim.
   *
   * Clearing rather than restoring the previous value is safe: a slot is only
   * claimable once the previous request is past its cooldown, so the value
   * being discarded was already spent.
   */
  async releaseVerificationCodeSlot(
    input: ReleaseVerificationCodeSlotInput,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(integrationWhatsappModel)
      .set({ verificationCodeRequestedAt: null })
      .where(
        and(
          workspaceIntegrationFilter(input),
          eq(
            integrationWhatsappModel.verificationCodeRequestedAt,
            input.claimedAt,
          ),
        ),
      )
  }

  /** Whether the number backing this inbox auto-records in-app calls. */
  async isCallRecordingEnabledForInbox(
    input: { workspaceId: string; inboxId: string },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const [row] = await tx
      .select({ enabled: integrationWhatsappModel.callRecordingEnabled })
      .from(integrationWhatsappModel)
      .where(
        and(
          eq(integrationWhatsappModel.inboxId, input.inboxId),
          eq(integrationWhatsappModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
    return row?.enabled === true
  }

  /** Toggle auto-recording of in-app calls for this number. */
  async updateCallRecordingEnabled(
    input: WorkspaceIntegrationRef & { enabled: boolean },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(integrationWhatsappModel)
      .set({ callRecordingEnabled: input.enabled })
      .where(workspaceIntegrationFilter(input))
  }

  /** Sets the Pix-with-redirect send policy; `null` when the number is not in this workspace. */
  async updatePixRedirectEnabled(
    input: WorkspaceIntegrationRef & { enabled: boolean },
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({ pixRedirectEnabled: input.enabled })
      .where(workspaceIntegrationFilter(input))
      .returning()

    return row ?? null
  }

  /** Updates recording/retention/transcription settings for a number (Calls card). */
  async updateCallSettings(
    input: UpdateCallSettingsInput,
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set(input.values)
      .where(
        input.onlyWhileRecording
          ? and(
              workspaceIntegrationFilter(input),
              eq(integrationWhatsappModel.callRecordingEnabled, true),
            )
          : workspaceIntegrationFilter(input),
      )
      .returning()

    return row ?? null
  }

  /** Sets (or clears) the flow started when Meta hands a conversation to this app. */
  async updateHandoverResumeFlow(
    input: WorkspaceIntegrationRef & { handoverResumeFlowId: string | null },
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({ handoverResumeFlowId: input.handoverResumeFlowId })
      .where(workspaceIntegrationFilter(input))
      .returning()

    return row ?? null
  }

  /**
   * Stores a routing-roles snapshot unless a newer one (by `checkedAt`) is
   * already stored: two syncs answered out of order never let the older Meta
   * answer win. A `lastSyncFailedAt` newer than the snapshot is kept. `null` when the row is missing or a newer snapshot kept it.
   * The same statement lifts the auto-take suspension (`2494191`) when the
   * snapshot shows `escalation` AND was obtained after the refusal: only a later
   * successful refresh that shows the role clears it, and no read-then-write can
   * interleave.
   */
  async updateRoutingRolesIfNewer(
    input: WorkspaceIntegrationRef & { routingRoles: RoutingRolesSnapshot },
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({
        // A failure newer than this snapshot's lookup (`checkedAt`) survives the
        // write, decided in the statement so a failure recorded meanwhile is
        // never erased by an older successful answer.
        routingRoles: sql`CASE WHEN COALESCE(${integrationWhatsappModel.routingRoles} ->> 'lastSyncFailedAt', '') > ${input.routingRoles.checkedAt} THEN ${JSON.stringify(input.routingRoles)}::jsonb || jsonb_build_object('lastSyncFailedAt', ${integrationWhatsappModel.routingRoles} ->> 'lastSyncFailedAt') ELSE ${JSON.stringify(input.routingRoles)}::jsonb END`,
        ...(input.routingRoles.enabled &&
        input.routingRoles.roles.includes(threadControlRoles.enum.escalation)
          ? {
              // Only an answer obtained AFTER the refusal lifts it: a sync that
              // started before a 2494191 (checkedAt is the lookup's start) is older
              // than the refusal and must not undo it.
              autoTakeSuspendedAt: sql`CASE WHEN ${integrationWhatsappModel.autoTakeSuspendedAt} < ${input.routingRoles.checkedAt}::timestamptz THEN NULL ELSE ${integrationWhatsappModel.autoTakeSuspendedAt} END`,
            }
          : {}),
      })
      .where(
        and(
          workspaceIntegrationFilter(input),
          sql`COALESCE(${integrationWhatsappModel.routingRoles} ->> 'checkedAt', '') < ${input.routingRoles.checkedAt}`,
        ),
      )
      .returning()

    return row ?? null
  }

  /**
   * Records a failed roles check beside the last good snapshot
   * (`routingRoles.lastSyncFailedAt`), keeping the newest failure time. A row
   * that never had a snapshot has nothing to mark: it already reads as not
   * fresh. `null` when nothing was written.
   */
  async markRoutingRolesSyncFailed(
    input: WorkspaceIntegrationRef & { failedAt: string },
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({
        routingRoles: sql`jsonb_set(${integrationWhatsappModel.routingRoles}, '{lastSyncFailedAt}', to_jsonb(${input.failedAt}::text))`,
      })
      .where(
        and(
          workspaceIntegrationFilter(input),
          sql`${integrationWhatsappModel.routingRoles} IS NOT NULL`,
          sql`COALESCE(${integrationWhatsappModel.routingRoles} ->> 'lastSyncFailedAt', '') < ${input.failedAt}`,
        ),
      )
      .returning()

    return row ?? null
  }

  /**
   * Suspends automatic take-back after Meta rejected a `take` with 2494191
   * (this app does not hold `escalation`). Keeps the first suspension time;
   * `null` when the row is missing or already suspended.
   */
  async suspendAutoTake(
    input: WorkspaceIntegrationRef & { suspendedAt: Date },
    tx: DatabaseClient = db,
  ): Promise<IntegrationWhatsappModel | null> {
    const [row] = await tx
      .update(integrationWhatsappModel)
      .set({ autoTakeSuspendedAt: input.suspendedAt })
      .where(
        and(
          workspaceIntegrationFilter(input),
          isNull(integrationWhatsappModel.autoTakeSuspendedAt),
        ),
      )
      .returning()

    return row ?? null
  }
}

export const integrationWhatsappRepository = new IntegrationWhatsappRepository()
