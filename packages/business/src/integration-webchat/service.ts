import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  and,
  db,
  eq,
  findOrFail,
  inArray,
  relationsFilterToSQL,
} from "@chatbotx.io/database/client"
import {
  contactSources,
  type WebchatPersistentMenu,
} from "@chatbotx.io/database/partials"
import { connectionRepository } from "@chatbotx.io/database/repositories"
import {
  contactInboxModel,
  contactModel,
  conversationModel,
  integrationWebchatModel,
} from "@chatbotx.io/database/schema"
import type {
  ConnectionModel,
  IntegrationWebchatModel,
  WorkspaceModel,
} from "@chatbotx.io/database/types"
import { parsePagination } from "@chatbotx.io/database/utils"
import { emit } from "@chatbotx.io/event-bus"
import { emitContactCreated } from "@chatbotx.io/events"
import type { AuthValue } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { randomString } from "remeda"
import { dispatchAuditRecord } from "../audit/dispatcher"
import { BaseService } from "../base.service"
import {
  CONNECTION_STORE_BINDINGS,
  type ConnectionQuotaConsumption,
  upsertConnectionRow,
  withQuotaCompensation,
} from "../connection"
import {
  connectionStateService,
  createPendingRelease,
} from "../connection/state-service"
import { webTouchService } from "../contact-activity/web-touch"
import { finalizeContactProfile } from "../contact-locale"
import { contactReferralEventService } from "../contact-referral-event/service"
import { channelLimitReachedException, notFoundException } from "../errors"
import { flowService } from "../flow/service"
import { inboxService } from "../inbox/service"
import { messageCleanupService } from "../message-cleanup/service"
import { quotaEnforcementService } from "../quota-enforcement/service"
import { dispatchStagedInstalls } from "../template/installation-dispatch"
import {
  assertReferencable,
  assertResourceEditable,
  changedKeysOf,
  withDeleteGuard,
} from "../template/installed-resource.service"
import { withTemplateLockedTransaction } from "../template/template-resource-locks"
import { type WorkspaceQuotaConsumption, workspaceService } from "../workspace"
import { brandWebchatMenus } from "./branding"
import { recordGuestMessage } from "./record-guest-message"

export type UpdateWebchatData = Partial<{
  name: string
  enable: boolean
  authorizedDomains: string[]
  conversationStarters: unknown[]
  persistentMenus: WebchatPersistentMenu[]
  brandColor: string
  hideHeader: boolean
  showLogo: boolean
  hideMessageInput: boolean
  customCss: string | null
  welcomeFlowId: string | null
}>

export type CreateWebchatRequest = {
  name: string
  auth: Record<string, unknown>
  enable: boolean
  authorizedDomains: string[]
  conversationStarters: unknown[]
  persistentMenus: WebchatPersistentMenu[]
  brandColor: string
  hideHeader: boolean
  showLogo: boolean
  hideMessageInput: boolean
  customCss: string | null
  welcomeFlowId?: string | null
}

export type UpdateWebchatRequest = Partial<CreateWebchatRequest>

class IntegrationWebchatService extends BaseService {
  recordGuestMessage = recordGuestMessage

  /**
   * Normalizes `welcomeFlowId` and validates that it belongs to the caller's
   * workspace. Shared by `create` and `update` so the public API and the
   * private action can never drift on this field (a divergence caught in
   * review: the private action normalized falsy values to `null` but never
   * validated ownership, and the public handler did neither).
   *
   * `undefined` means "field not present in this partial update" and is
   * passed through as-is so the caller's `.set()` skips the column; an
   * empty-string/falsy value normalizes to `null` (clear the welcome flow).
   */
  private async resolveWelcomeFlowId(
    welcomeFlowId: string | null | undefined,
    workspaceId: string,
    tx?: DatabaseClient,
  ): Promise<string | null | undefined> {
    if (welcomeFlowId === undefined) {
      return
    }
    if (!welcomeFlowId) {
      return null
    }

    const flow = await flowService.findActiveById({
      id: welcomeFlowId,
      workspaceId,
      tx,
    })
    if (!flow) {
      throw notFoundException("Welcome flow not found")
    }
    return welcomeFlowId
  }

  /**
   * Provisions a new Inbox + IntegrationWebchat row together, mirroring
   * `createWebchatAction` (`apps/builder/src/features/integration-webchat/
   * actions/create-webchat.action.ts`) — a pre-minted id doubles as both the
   * IntegrationWebchat row id and the Inbox's `sourceId`. Webchat is not
   * linked to an external platform, so unlike other channels there is no
   * real external id to dedup on; the self-referential id keeps `Inbox`'s
   * `(workspaceId, channel, sourceId)` unique constraint satisfied.
   *
   * Callers installing from a template MUST catch
   * `channelLimitReachedException` specifically — thrown either by the
   * upfront `quotaEnforcementService.isAtLimit` guard below (the common
   * case: quota already exhausted before any row is touched) or, on a rare
   * race, by `upsertConnectionRow`'s `connectionStateService.transition`
   * call once the target workspace's channel quota is exhausted — and
   * degrade to a per-webchat warn+skip, never letting it abort the whole
   * install transaction. This is why `create` does NOT wrap itself in
   * `withQuotaCompensation`'s own `db.transaction`: it runs inside a
   * CALLER-SUPPLIED `tx` (the bulk install loop shares one transaction
   * across many webchats), so the exception must propagate to that
   * caller's existing per-item catch untouched.
   */
  async create(
    props: {
      workspaceId: string
      ownerId: string
      data: CreateWebchatRequest
      /**
       * Supplied by a caller that owns `tx` and may still fail after this
       * returns (read-back, COMMIT) — it compensates the channel slot from
       * its own catch (`withQuotaCompensation`). Omitted: tracked locally.
       */
      quotaConsumption?: ConnectionQuotaConsumption
    },
    tx: DatabaseClient,
  ): Promise<{
    integration: IntegrationWebchatModel
    connection: ConnectionModel
  }> {
    const { workspaceId, ownerId, data } = props
    if (data.welcomeFlowId) {
      // `tx` is the caller's: its lock on the welcome flow lasts until commit.
      await assertReferencable({
        workspaceId,
        parents: [{ kind: "flow", resourceId: data.welcomeFlowId }],
        tx,
      })
    }

    // Guard against inserting an Inbox + IntegrationWebchat + disconnected
    // Connection row for a webchat the owner can never actually use: without
    // this pre-check, a quota-exhausted `connect.completed` transition (see
    // `upsertConnectionRow` below) still throws AFTER those rows already
    // landed in this caller-owned `tx`, and the template bulk-install loop's
    // per-item catch (`webchatsAdapter.insert`) swallows that error to keep
    // installing the rest — leaving an orphaned, never-counted webchat
    // behind instead of rolling it back.
    if (
      await quotaEnforcementService.isAtLimit({
        userId: ownerId,
        metric: "channels",
      })
    ) {
      throw channelLimitReachedException()
    }
    const webchatId = createId()
    const welcomeFlowId = await this.resolveWelcomeFlowId(
      data.welcomeFlowId ?? null,
      workspaceId,
      tx,
    )

    const { inbox } = await inboxService.create({
      tx,
      ownerId,
      data: {
        id: webchatId,
        workspaceId,
        channel: "webchat",
        name: data.name,
        sourceId: webchatId,
      },
      skipQuota: true,
    })

    const quotaConsumption: ConnectionQuotaConsumption =
      props.quotaConsumption ?? {
        consumed: false,
        workspaceUsageIncremented: false,
      }

    const persistentMenus = await brandWebchatMenus({
      persistentMenus: data.persistentMenus,
      workspaceId,
      tx,
    })
    // `id === inboxId === sourceId` — the webchat binding's
    // `identityColumn: "id"` (`store-bindings.ts`) sets `IntegrationWebchat
    // .id` to this same `webchatId` on insert.
    const connection = await upsertConnectionRow({
      tx,
      workspaceId,
      provider: "webchat",
      kind: "channel",
      descriptor: { sourceId: webchatId, displayName: data.name },
      auth: data.auth as unknown as AuthValue,
      extraConfig: {
        enable: data.enable,
        authorizedDomains: data.authorizedDomains,
        conversationStarters: data.conversationStarters,
        persistentMenus,
        brandColor: data.brandColor,
        hideHeader: data.hideHeader,
        showLogo: data.showLogo,
        hideMessageInput: data.hideMessageInput,
        customCss: data.customCss,
        welcomeFlowId: welcomeFlowId ?? null,
      },
      existing: undefined,
      store: CONNECTION_STORE_BINDINGS.webchat as NonNullable<
        (typeof CONNECTION_STORE_BINDINGS)["webchat"]
      >,
      ownerId,
      quotaConsumption,
      inboxId: inbox.id,
    })

    const created = await tx.query.integrationWebchatModel.findFirst({
      where: { inboxId: inbox.id },
    })
    if (!created) {
      throw new Error(
        `integrationWebchatService.create: IntegrationWebchat row missing for inbox ${inbox.id}`,
      )
    }

    return { integration: created, connection }
  }

  async delete(input: { workspaceId: string; id: string }): Promise<void> {
    const [integrationWebchat, workspace] = await Promise.all([
      findOrFail({
        table: integrationWebchatModel,
        where: { workspaceId: input.workspaceId, id: input.id },
        message: "Integration Webchat not found",
      }),
      workspaceService.findById({ id: input.workspaceId }),
    ])

    // `withDeleteGuard` may re-run its body, so each run overwrites the handle.
    const pendingRelease = createPendingRelease()
    await withDeleteGuard(
      {
        workspaceId: input.workspaceId,
        targets: [
          { resourceKind: "integrationWebchat", resourceIds: [input.id] },
        ],
      },
      async (tx) => {
        pendingRelease.current = null
        await this.deleteInTx(tx, {
          workspaceId: input.workspaceId,
          ids: [integrationWebchat.id],
        })

        await connectionStateService.disconnectInbox({
          inboxId: integrationWebchat.inboxId,
          ownerId: workspace.ownerId,
          workspaceId: input.workspaceId,
          tx,
          pendingRelease,
        })
      },
    )
    await connectionStateService.releasePendingQuota(pendingRelease.current)

    await this.audit(
      "disconnect",
      `disconnected the Webchat channel (#${integrationWebchat.id})`,
    )
  }

  /**
   * The delete core (the webchat row only), shared with the template uninstall
   * so there is one implementation. The inbox disconnect stays with the
   * caller: inline in the public delete, a recorded post-commit effect in the
   * uninstall. Returns the ids actually deleted.
   */
  async deleteInTx(
    tx: DatabaseClient,
    input: { workspaceId: string; ids: string[] },
  ): Promise<string[]> {
    const rows = await tx
      .delete(integrationWebchatModel)
      .where(
        and(
          eq(integrationWebchatModel.workspaceId, input.workspaceId),
          inArray(integrationWebchatModel.id, input.ids),
        ),
      )
      .returning({ id: integrationWebchatModel.id })
    return rows.map((row) => String(row.id))
  }

  /**
   * Optionally provisions a workspace, then reuses `create` (above) inside
   * the same transaction to insert the Inbox + IntegrationWebchat row.
   */
  async createWithWorkspace(input: {
    workspaceId?: string
    ownerId?: string
    createdBy: string
    actorUserId?: string
    workspaceName: string
    data: CreateWebchatRequest
    /** Server-resolved tenant of the request host; see `workspaceService.resolveWorkspaceTenant`. */
    hostTenantId?: string
  }): Promise<{
    workspaceId: string
    createdWorkspace: boolean
    webchatId: string
    connection: ConnectionModel
  }> {
    const { createdBy, workspaceName, data } = input
    // Resolved up front: `withQuotaCompensation` needs the quota owner to
    // hand the channel slot back if the transaction below rolls back.
    const ownerId =
      input.ownerId ??
      (input.workspaceId
        ? (
            await workspaceService.findOrFail({
              where: { id: input.workspaceId },
            })
          ).ownerId
        : createdBy)

    // Both seats are taken outside SQL (Redis + UserQuota), so a rollback of
    // the transaction cannot hand them back on its own — same pattern as the
    // other first-channel connects (telegram, whatsapp, api).
    const quotaConsumption: ConnectionQuotaConsumption = {
      consumed: false,
      workspaceUsageIncremented: false,
    }
    const workspaceQuotaConsumption: WorkspaceQuotaConsumption = {
      consumed: false,
    }
    const result = await withQuotaCompensation(
      {
        ownerId,
        quotaConsumption,
        workspaceQuotaConsumption,
        context: { provider: "webchat", createdBy },
      },
      () =>
        db.transaction(async (tx) => {
          let workspaceId = input.workspaceId
          let createdWorkspace = false

          if (!workspaceId) {
            const newWorkspace = await workspaceService.create({
              tx,
              createdBy,
              data: {
                name: workspaceName,
                timezone: "UTC",
                ownerId,
              },
              quotaConsumption: workspaceQuotaConsumption,
              hostTenantId: input.hostTenantId,
            })
            workspaceId = newWorkspace.id
            createdWorkspace = true
          }

          const created = await this.create(
            { workspaceId, ownerId, data, quotaConsumption },
            tx,
          )

          return {
            workspaceId,
            createdWorkspace,
            webchatId: created.integration.id,
            connection: created.connection,
          }
        }),
    )

    if (result.createdWorkspace) {
      await dispatchStagedInstalls(result.workspaceId)
    }

    // Sanctioned exception: `createWithWorkspace` is reachable from
    // `authActionClient` (create-webchat.action.ts), which never puts
    // `workspaceId` into the ALS actor, so `this.audit()` would no-op. That
    // session caller passes its user explicitly; workspace-token callers
    // (`POST /v1/webchats`, `connections.create`) omit it so
    // `auditService.record` falls back to the token middleware's audit actor
    // instead of claiming the workspace owner acted.
    await dispatchAuditRecord({
      userId: input.actorUserId,
      workspaceId: result.workspaceId,
      action: "connect",
      detail: `connected a new Webchat channel (#${result.webchatId})`,
    })

    return result
  }

  async findByIdForWorkspaceOrNull(props: {
    id: string
    workspaceId: string
  }): Promise<IntegrationWebchatModel | undefined> {
    return await db.query.integrationWebchatModel.findFirst({
      where: { id: props.id, workspaceId: props.workspaceId },
    })
  }

  async findByIdForWorkspace(props: {
    id: string
    workspaceId: string
  }): Promise<IntegrationWebchatModel> {
    return await findOrFail({
      table: integrationWebchatModel,
      where: { id: props.id, workspaceId: props.workspaceId },
      message: "Webchat integration not found",
    })
  }

  async findOrCreateGuestConversation(input: {
    guestConversationId: string
    integration: Pick<IntegrationWebchatModel, "inboxId">
    locale?: string | null
    parentUrl?: string | null
    timezone?: string | null
    workspace: Pick<WorkspaceModel, "ownerId">
    workspaceId: string
  }) {
    const { integration, workspace } = input

    // Resolved before the quota transaction opens, so it holds no entry of the
    // dictionary; the transaction below receives ids only.
    const webTouches = await webTouchService.resolve({
      url: input.parentUrl,
      workspaceId: input.workspaceId,
    })

    const result = await quotaEnforcementService.createNewContactWithMac({
      ownerId: workspace.ownerId,
      workspaceId: input.workspaceId,
      create: async (tx) => {
        const finalizedProfile = finalizeContactProfile({
          locale: input.locale,
          timezone: input.timezone,
        })
        const contact = await tx
          .insert(contactModel)
          .values({
            id: createId(),
            workspaceId: input.workspaceId,
            email: input.guestConversationId,
            gender: "unknown",
            firstName: "Guest",
            lastName: randomString(10),
            locale: finalizedProfile.locale,
            timezone: finalizedProfile.timezone,
          })
          .returning()
          .then((rows) => rows[0])
        if (!contact) {
          throw notFoundException("Contact not found")
        }

        const contactInbox = await tx
          .insert(contactInboxModel)
          .values({
            id: createId(),
            inboxId: integration.inboxId,
            contactId: contact.id,
            originalContactId: contact.id,
            source: contactSources.enum.webchat,
            sourceId: input.guestConversationId,
            channel: "webchat",
            language: finalizedProfile.language,
            webchatParentUrl: input.parentUrl,
          })
          .returning()
          .then((rows) => rows[0])
        if (!contactInbox) {
          throw notFoundException("Contact inbox not found")
        }

        await messageCleanupService.cancelByInboxSource({
          inboxId: integration.inboxId,
          sourceIds: [contactInbox.sourceId],
          tx,
        })

        const conversation = await tx
          .insert(conversationModel)
          .values({
            id: createId(),
            workspaceId: input.workspaceId,
            contactId: contact.id,
          })
          .returning()
          .then((rows) => rows[0])
        if (!conversation) {
          throw notFoundException("Conversation not found")
        }

        await webTouchService.record({
          contactId: contact.id,
          occurredAt: contact.createdAt,
          references: webTouches,
          tx,
          workspaceId: input.workspaceId,
        })
        // The landing page's ad click id, if any ("Ad unknown" touch).
        await contactReferralEventService.recordWebClick(
          {
            workspaceId: input.workspaceId,
            contactId: contact.id,
            contactInboxId: contactInbox.id,
            pageUrl: input.parentUrl,
            occurredAt: contact.createdAt,
          },
          tx,
        )

        return {
          value: { contact, contactInbox, conversation },
          contactId: contact.id,
          contactInboxId: contactInbox.id,
          inboxId: integration.inboxId,
        }
      },
    })
    if (!result.ok) {
      return null
    }

    await emitContactCreated(
      input.workspaceId,
      result.value.contact.id,
      result.value.contact.firstName || undefined,
      result.value.contact.phoneNumber || undefined,
      result.value.contact.email || undefined,
      result.value.contactInbox.id,
    )
    // Counted at creation: the widget creates the guest on page open, usually
    // before any message is sent.
    emit("analytics:dashboard", {
      eventType: "contact:created",
      workspaceId: input.workspaceId,
      contactId: result.value.contactInbox.id,
      occurredAt: result.value.contact.createdAt,
      source: result.value.contactInbox.source,
      sourceId: result.value.contactInbox.sourceId,
      channel: result.value.contactInbox.channel,
      inboxId: result.value.contactInbox.inboxId,
      language: result.value.contactInbox.language,
      metadata: {
        triggerContext: {
          triggerSource: "api",
          triggerHandler: "createWebchatMessage",
          triggerType: "contact_created",
        },
      },
    })
    // `webTouches` is the guest's canonical page set, so a first message sent
    // in the same request does not resolve it again for the contact's origin.
    return { ...result.value, webTouches }
  }

  async list(input: {
    workspaceId: string
    page?: number
    perPage?: number
  }): Promise<{ data: IntegrationWebchatModel[]; pageCount: number }> {
    const where = {
      workspaceId: input.workspaceId,
    }

    const pagination = parsePagination(input)
    const [data, totalRows] = await Promise.all([
      db.query.integrationWebchatModel.findMany({
        where,
        orderBy: {
          createdAt: "desc",
        },
        ...pagination,
      }),
      pagination?.limit
        ? db.$count(
            integrationWebchatModel,
            relationsFilterToSQL(integrationWebchatModel, where),
          )
        : Promise.resolve(1),
    ])

    const pageCount = pagination?.limit
      ? Math.ceil(totalRows / pagination.limit)
      : 1
    return { data, pageCount }
  }

  async update(input: {
    workspaceId: string
    id: string
    data: UpdateWebchatData
    tx?: DatabaseClient
  }): Promise<void> {
    if (!input.tx) {
      // The webchat and its welcome flow are locked before the stored row is
      // read, so the diff that decides the guard is computed under the lock.
      await withTemplateLockedTransaction(
        async (tx) => {
          await this.update({ ...input, tx })
        },
        {
          workspaceId: input.workspaceId,
          initialKeys: [
            { kind: "integrationWebchat", resourceId: input.id },
            ...(input.data.welcomeFlowId
              ? [
                  {
                    kind: "flow" as const,
                    resourceId: input.data.welcomeFlowId,
                  },
                ]
              : []),
          ],
        },
      )
      return
    }

    const { workspaceId, id, data, tx } = input

    // Diffed against the stored row: the builder form submits every field, and
    // enabling the widget or editing its domains is the installer's.
    const existingWebchat = await tx.query.integrationWebchatModel.findFirst({
      where: { id, workspaceId },
    })
    if (existingWebchat) {
      await assertResourceEditable({
        workspaceId,
        resourceKind: "integrationWebchat",
        resourceIds: [id],
        changedKeys: changedKeysOf(existingWebchat, data),
        referencedParents: data.welcomeFlowId
          ? [{ kind: "flow", resourceId: data.welcomeFlowId }]
          : [],
        tx,
      })
    }

    // `welcomeFlowId` is normalized (falsy -> null) and validated as
    // workspace-owned here — not by callers — so the public API and the
    // private action can't drift on this field, and a caller can't point it
    // at another workspace's flow. `"welcomeFlowId" in data` distinguishes
    // "field absent from this partial update" (leave column alone) from
    // "field explicitly set to null/empty" (clear it).
    const welcomeFlowId =
      "welcomeFlowId" in data
        ? await this.resolveWelcomeFlowId(data.welcomeFlowId, workspaceId, tx)
        : undefined

    const persistentMenus =
      "persistentMenus" in data
        ? await brandWebchatMenus({
            persistentMenus: data.persistentMenus,
            workspaceId,
            tx,
          })
        : undefined

    // `workspaceId` scopes the row, it is never written: assigning it in `set`
    // would silently move the webchat to another workspace on a mismatched
    // (id, workspaceId) pair. Callers pre-check via `findByIdForWorkspace`, but
    // this method accepts a `workspaceId` and must enforce it on its own.
    await tx
      .update(integrationWebchatModel)
      .set({
        ...data,
        conversationStarters: data.conversationStarters as never,
        persistentMenus,
        ...("welcomeFlowId" in data ? { welcomeFlowId } : {}),
      })
      .where(
        and(
          eq(integrationWebchatModel.id, id),
          eq(integrationWebchatModel.workspaceId, workspaceId),
        ),
      )

    if (data.name === undefined) {
      return
    }

    const connection = await connectionRepository.findByProviderSourceId(
      {
        workspaceId,
        provider: "webchat",
        sourceId: id,
      },
      tx,
    )
    if (!connection) {
      return
    }

    await connectionStateService.updateDisplayName({
      id: connection.id,
      workspaceId,
      displayName: data.name,
      tx,
    })
  }
}

export const integrationWebchatService = new IntegrationWebchatService()
