import {
  inboxService,
  messengerIntegrationService,
} from "@chatbotx.io/business"
import type { DiscoveryRow } from "@chatbotx.io/business/contact-info-discovery"
import type { InboxModel } from "@chatbotx.io/database/types"
import { mapToChannelError } from "@chatbotx.io/integration-messenger"
import {
  listConversations,
  listMessages,
} from "@chatbotx.io/integration-messenger/apis/sync"
import {
  messengerAuthSchema,
  parseApiDate,
  participantSourceId,
  splitName,
} from "../../coexist/messenger-helpers"
import type {
  ContactScanAdapter,
  ContactScanMessagePage,
  ContactScanPage,
} from "../adapter"
import { classifyChannelErrorForScan } from "../graph-error"
import { bucUsageToSignal, readBackoffFromErrorResponse } from "../usage-signal"

export type MessengerContactScanContext = {
  inbox: InboxModel
  accessToken: string
  version: string | undefined
  pageId: string
}

export const messengerContactScanAdapter: ContactScanAdapter<MessengerContactScanContext> =
  {
    channel: "messenger",
    provider: "messenger",

    async loadContext({ workspaceId, integrationId }) {
      const integration =
        await messengerIntegrationService.findByIdForWorkspace({
          id: integrationId,
          workspaceId,
        })
      if (!integration) {
        return null
      }

      const parsedAuth = messengerAuthSchema.safeParse(integration.auth)
      if (!parsedAuth.success) {
        return null
      }

      const inbox = await inboxService.find({
        where: { id: integration.inboxId, workspaceId },
      })
      if (!inbox) {
        return null
      }

      return {
        inbox,
        accessToken: parsedAuth.data.tokens.accessToken,
        version: parsedAuth.data.metadata?.version,
        pageId: integration.pageId,
      }
    },

    async listPage({ context, cursor, limit }): Promise<ContactScanPage> {
      // No inline retry: a transient failure or a rate limit is handed back to
      // the engine, which waits through the queue instead of sleeping here.
      const page = await listConversations({
        pageId: context.pageId,
        accessToken: context.accessToken,
        version: context.version,
        after: cursor,
        limit,
      })

      const entries: ContactScanPage["entries"] = []
      for (const conv of page.data) {
        const participant = participantSourceId(conv, context.pageId)
        if (!participant) {
          continue
        }
        const { firstName, lastName, displayName } = splitName(participant.name)
        entries.push({
          conversationId: conv.id,
          contact: {
            sourceId: participant.sourceId,
            firstName,
            lastName,
            displayName,
          },
          updatedAt: conv.updated_time ? new Date(conv.updated_time) : null,
        })
      }

      return {
        entries,
        after: page.after,
        usageSignal: bucUsageToSignal(page.bucUsage),
      }
    },

    async readMessagePage({
      context,
      conversationId,
      peerId,
      cursor,
      signal,
    }): Promise<ContactScanMessagePage> {
      signal.throwIfAborted()
      const page = await listMessages({
        conversationId,
        accessToken: context.accessToken,
        version: context.version,
        after: cursor,
        light: true,
      })
      return {
        rows: page.data.map(
          (message): DiscoveryRow => ({
            createdAt: parseApiDate(message.created_time) ?? null,
            text: message.message ?? null,
            fromCustomer: message.from?.id === peerId,
            // The light read has no attachments: every listed message counts.
            hasContent: true,
          }),
        ),
        after: page.after,
        usageSignal: bucUsageToSignal(page.bucUsage),
        complete: true,
      }
    },

    // No Messenger read answer has been proven to mean "this thread is gone"
    // (`100/33` is the same answer for a missing permission): all stay systemic.
    isConversationUnavailable: () => false,

    classifyError: ({ error }) =>
      classifyChannelErrorForScan({ error, mapToChannelError }),

    readBackoff: ({ error }) => readBackoffFromErrorResponse(error),
  }
