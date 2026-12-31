import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import { integrationTypes } from "@chatbotx.io/database/partials"
import { integrationApiRepository } from "@chatbotx.io/database/repositories"
import type {
  ConnectionModel,
  IntegrationApiModel,
} from "@chatbotx.io/database/types"
import type { AuthValue } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { dispatchAuditRecord } from "../audit/dispatcher"
import { BaseService } from "../base.service"
import {
  CONNECTION_STORE_BINDINGS,
  type ConnectionQuotaConsumption,
  upsertConnectionRow,
  withQuotaCompensation,
} from "../connection"
import { connectionStateService } from "../connection/state-service"
import { ChatbotXException, notFoundException } from "../errors"
import { inboxService } from "../inbox/service"
import { assertPublicUrl } from "../net/ssrf-guard"
import { dispatchStagedInstalls } from "../template/installation-dispatch"
import type { WorkspaceQuotaConsumption } from "../workspace/quota-consumption"
import {
  generateApiChannelToken,
  generateSigningSecret,
} from "../workspace-api-token/credentials"

type ConnectIntegrationApiInput = {
  ownerId: string
  actorUserId?: string
  workspaceId?: string
  name: string
  auth: AuthValue
  tokenHash: string
  tokenPrefix: string
  callbackUrl: string | null
  /** First-channel path: creates the workspace on `tx`; thread `quotaConsumption` into `workspaceService.create` so a rollback hands the seat back. */
  createWorkspace?: (
    tx: DatabaseClient,
    quotaConsumption: WorkspaceQuotaConsumption,
  ) => Promise<string>
}

type CreateApiWithTokenInput = {
  ownerId: string
  actorUserId?: string
  workspaceId?: string
  name: string
  callbackUrl?: string | null
  createWorkspace?: ConnectIntegrationApiInput["createWorkspace"]
}

type DisconnectIntegrationApiInput = {
  id: string
  inboxId: string
  workspaceId: string
  ownerId: string
}

const inboxDisconnectedException = () =>
  new ChatbotXException(
    "The inbox of this API channel is disconnected",
    "inboxDisconnected",
    400,
  )

class IntegrationApiService extends BaseService {
  async connect(input: ConnectIntegrationApiInput): Promise<{
    workspaceId: string
    inbox: IntegrationApiModel
    connection: ConnectionModel
  }> {
    const quotaConsumption: ConnectionQuotaConsumption = {
      consumed: false,
      workspaceUsageIncremented: false,
    }
    const workspaceQuotaConsumption: WorkspaceQuotaConsumption = {
      consumed: false,
    }
    const result = await withQuotaCompensation(
      {
        ownerId: input.ownerId,
        quotaConsumption,
        workspaceQuotaConsumption,
        context: { provider: "api", actorUserId: input.actorUserId },
      },
      () =>
        db.transaction(async (tx) => {
          const workspaceCreated = !input.workspaceId
          const workspaceId =
            input.workspaceId ??
            (await input.createWorkspace?.(tx, workspaceQuotaConsumption))
          if (!workspaceId) {
            throw new Error(
              "integrationApiService.connect: workspaceId or createWorkspace is required",
            )
          }

          const apiId = createId()
          const { inbox } = await inboxService.create({
            tx,
            ownerId: input.ownerId,
            data: {
              id: apiId,
              workspaceId,
              name: input.name,
              channel: integrationTypes.enum.api,
              sourceId: apiId,
            },
            skipQuota: true,
          })

          // `id === inboxId === sourceId` — the API binding's
          // `identityColumn: "id"` (`store-bindings.ts`) sets `IntegrationApi
          // .id` to this same `apiId` on insert, keeping one id for the
          // inbox, the integration row, and the connection's sourceId.
          const connection = await upsertConnectionRow({
            tx,
            workspaceId,
            provider: "api",
            kind: "channel",
            descriptor: { sourceId: apiId, displayName: input.name },
            auth: input.auth,
            extraConfig: {
              tokenHash: input.tokenHash,
              tokenPrefix: input.tokenPrefix,
              callbackUrl: input.callbackUrl,
            },
            existing: undefined,
            store: CONNECTION_STORE_BINDINGS.api as NonNullable<
              (typeof CONNECTION_STORE_BINDINGS)["api"]
            >,
            ownerId: input.ownerId,
            quotaConsumption,
            actorUserId: input.actorUserId,
            inboxId: inbox.id,
          })

          const integration = await integrationApiRepository.findByInboxId(
            inbox.id,
            tx,
          )
          if (!integration) {
            throw new Error(
              `integrationApiService.connect: IntegrationApi row missing for inbox ${inbox.id}`,
            )
          }

          return {
            workspaceId,
            inbox: integration,
            connection,
            workspaceCreated,
          }
        }),
    )

    if (result.workspaceCreated) {
      await dispatchStagedInstalls(result.workspaceId)
    }

    // Sanctioned exception: `connect()` is reachable from `authActionClient`
    // (create-api.action.ts), which never puts `workspaceId` into the ALS
    // actor, so `this.audit()` would no-op. That session caller passes its
    // user explicitly; the workspace-token caller (`connections.create` via
    // `createWithToken`) omits it so `auditService.record` falls back to the
    // token middleware's audit actor and keeps the token source.
    if (result.workspaceCreated) {
      // Matches the other 5 "connect channel creates a new workspace" flows
      // (WhatsApp/Instagram x2/Messenger/Telegram/Webchat) — API channel is
      // the 6th entry point that can create a workspace on connect.
      await dispatchAuditRecord({
        userId: input.actorUserId,
        workspaceId: result.workspaceId,
        action: "create",
        detail: `created the workspace (#${result.workspaceId})`,
      })
    }
    await dispatchAuditRecord({
      userId: input.actorUserId,
      workspaceId: result.workspaceId,
      action: "create",
      detail: `created a new API key (#${result.inbox.id})`,
    })

    return result
  }

  async createWithToken(input: CreateApiWithTokenInput): Promise<{
    workspaceId: string
    inboxId: string
    token: string
    connection: ConnectionModel
  }> {
    const callbackUrl = input.callbackUrl ?? null
    if (callbackUrl) {
      try {
        await assertPublicUrl(callbackUrl, "API channel callback URL")
      } catch (error) {
        throw new ChatbotXException(
          error instanceof Error
            ? error.message
            : "Invalid API channel callback URL",
          "invalidRequestData",
          422,
        )
      }
    }

    const { token, tokenHash, tokenPrefix } = await generateApiChannelToken()
    const result = await this.connect({
      ...input,
      auth: {
        authType: "custom",
        callbackUrl,
        signingSecret: generateSigningSecret(),
      },
      tokenHash,
      tokenPrefix,
      callbackUrl,
    })

    return {
      workspaceId: result.workspaceId,
      inboxId: result.inbox.id,
      token,
      connection: result.connection,
    }
  }

  /** Replaces the channel's token. Only a connected channel gets a new one. */
  async rotateToken(input: {
    id: string
    workspaceId: string
  }): Promise<{ token: string }> {
    const { id, workspaceId } = input
    const integration = await integrationApiRepository.findWorkspaceIntegration(
      { id, workspaceId },
    )
    if (!integration) {
      throw notFoundException("Integration API not found")
    }
    if (integration.inbox.status !== "connected") {
      throw inboxDisconnectedException()
    }

    const { token, tokenHash, tokenPrefix } = await generateApiChannelToken()

    // The write checks the status again: the channel may have been
    // disconnected since the read above.
    const rotated = await integrationApiRepository.rotateToken({
      id,
      workspaceId,
      tokenHash,
      tokenPrefix,
    })
    if (!rotated) {
      throw inboxDisconnectedException()
    }

    await this.audit("update", `rotated the API key (#${id})`)

    return { token }
  }

  async disconnect(input: DisconnectIntegrationApiInput): Promise<void> {
    await connectionStateService.runDisconnectInTransaction(
      {},
      async (tx, pendingRelease) => {
        await integrationApiRepository.deleteById(input.id, tx)
        await connectionStateService.disconnectInbox({
          inboxId: input.inboxId,
          ownerId: input.ownerId,
          workspaceId: input.workspaceId,
          tx,
          pendingRelease,
        })
      },
    )

    await this.audit("delete", `revoked an API key (#${input.id})`)
  }
}

export const integrationApiService = new IntegrationApiService()
