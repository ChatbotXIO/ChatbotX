import {
  type BulkImportChannelContactsResult,
  bulkImportChannelContacts,
  type ChannelContactImportLink,
} from "@chatbotx.io/business"
import {
  applyCoexistActivityUpdates,
  bulkImportMessages,
  type CoexistActivityUpdate,
  type HistoricalMessage,
} from "@chatbotx.io/business/coexist/historical-message-import"
import type { InboxModel } from "@chatbotx.io/database/types"
import type { IncomingContact } from "@chatbotx.io/sdk"
import pLimit from "p-limit"
import { logger } from "../../../lib/logger"

/**
 * Phase 4a extraction shim (`docs/plans/2026-09-09-automatic-contact-scan.md`)
 * — `bulkImportContacts` moved verbatim to
 * `packages/business/src/contact/bulk-import-channel-contacts.ts` as
 * `bulkImportChannelContacts`, since the Automatic Customer Scan worker
 * engine needs the same contact-import logic and worker code must not import
 * `db`. Re-exported under the original names so `messenger-sync.ts` /
 * `instagram-sync.ts` and their tests (which mock `./bulk-historical-import`)
 * are unaffected by the move.
 */
export const bulkImportContacts = bulkImportChannelContacts
export type ContactImportLink = ChannelContactImportLink
export type BulkImportContactsResult = BulkImportChannelContactsResult

// The historical message writer (snowflake ids, PK convergence, activity
// bumps) moved to `@chatbotx.io/business/coexist/historical-message-import` so
// the builder's per-contact resync can run it inline. Re-exported under the
// original names for the coexist handlers and their tests.
export {
  applyCoexistActivityUpdates,
  type BulkImportMessagesResult,
  bulkImportMessages,
  type CoexistActivityUpdate,
  createHistoricalIdFactory,
  decodeHistoricalId,
  type HistoricalIdFactory,
  type HistoricalMessage,
  maxNumericId,
} from "@chatbotx.io/business/coexist/historical-message-import"

/**
 * Legacy combined contact+messages entry used by WhatsApp coexist flush. New
 * Messenger sync path calls `bulkImportContacts` and `bulkImportMessages`
 * independently.
 */
export type HistoricalContactMessages = {
  contact: IncomingContact
  messages: HistoricalMessage[]
}

export type BulkImportHistoricalResult = {
  importedContacts: number
  importedMessages: number
  skippedContacts: number
  skippedMessages: number
  failedMessages: number
  contactInboxIds: Map<string, string>
  /** Aggregated Attachment row IDs across every per-contact insert in the
   *  batch. Caller drives the post-commit download enqueue. */
  insertedAttachmentIds: string[]
  failureReason?: string
}

/**
 * Backward-compat combined import for WhatsApp coexist flush. Internally
 * delegates to `bulkImportContacts` + per-contact `bulkImportMessages`.
 * Preserves the prior return shape (sourceId → contactInboxId map and
 * aggregate counters).
 */
export const bulkImportHistorical = async (props: {
  inbox: InboxModel
  workspaceId: string
  runId: string
  batch: HistoricalContactMessages[]
  /** `IntegrationWhatsapp.coexistAiReadsSyncedHistory` — when false (the
   *  default), `Conversation.aiContextLastMessageId` is advanced to the newest
   *  sync-inserted message id so the AI ignores this synced history; when
   *  true, the marker is left untouched and the AI reads the history. */
  aiReadsSyncedHistory: boolean
}): Promise<BulkImportHistoricalResult> => {
  const { inbox, workspaceId, runId, batch, aiReadsSyncedHistory } = props

  const contactsResult = await bulkImportContacts({
    inbox,
    workspaceId,
    contacts: batch.map((b) => b.contact),
  })

  const contactInboxIds = new Map<string, string>()
  for (const [sourceId, link] of contactsResult.contactInboxIds) {
    contactInboxIds.set(sourceId, link.contactInboxId)
  }

  let importedMessages = 0
  let skippedMessages = 0
  let failedMessages = 0
  const insertedAttachmentIds: string[] = []
  // Collected across the per-contact loop, then flushed in ONE statement per
  // table — keeps the ContactInbox/Conversation activity bumps out of the loop.
  const activityUpdates: CoexistActivityUpdate[] = []

  const limit = pLimit(3)
  await Promise.all(
    batch.map((entry) =>
      limit(async () => {
        if (entry.messages.length === 0) {
          return
        }
        const link = contactsResult.contactInboxIds.get(entry.contact.sourceId)
        if (!link) {
          // No link = the contact could not be set up (import error or workspace
          // cap) so its messages can never be imported. Count as FAILED, not
          // skipped: "skipped" means an intentional no-op (duplicate / outside
          // the retention window), whereas this is an error condition — same
          // semantics as the catch branch below.
          failedMessages += entry.messages.length
          return
        }
        try {
          const res = await bulkImportMessages({
            workspaceId,
            runId,
            contactInboxId: link.contactInboxId,
            contactId: link.contactId,
            conversationId: link.conversationId,
            messages: entry.messages,
          })
          importedMessages += res.importedMessages
          skippedMessages += res.skippedMessages
          for (const id of res.insertedAttachmentIds) {
            insertedAttachmentIds.push(id)
          }
          const aiMarkerMessageId = aiReadsSyncedHistory
            ? null
            : res.newestMessageId
          if (
            res.newestMessageAt !== null ||
            aiMarkerMessageId !== null ||
            res.firstCustomerMessageAt !== null
          ) {
            activityUpdates.push({
              contactInboxId: link.contactInboxId,
              contactId: link.contactId,
              conversationId: link.conversationId,
              newestMessageAt: res.newestMessageAt,
              oldestMessageAt: res.oldestMessageAt ?? res.newestMessageAt,
              newestIncomingMessageAt: res.newestIncomingMessageAt,
              aiMarkerMessageId,
              firstCustomerMessageAt: res.firstCustomerMessageAt,
            })
          }
        } catch (error) {
          logger.error(
            { error, runId, sourceId: entry.contact.sourceId },
            "[coexist] bulkImportMessages threw inside bulkImportHistorical",
          )
          failedMessages += entry.messages.length
        }
      }),
    ),
  )

  // One UPDATE per table for the whole bulk (not two per contact in the loop).
  await applyCoexistActivityUpdates(activityUpdates, { workspaceId })

  return {
    importedContacts: contactsResult.importedContacts,
    skippedContacts: contactsResult.skippedContacts,
    importedMessages,
    skippedMessages,
    failedMessages,
    contactInboxIds,
    insertedAttachmentIds,
    failureReason: contactsResult.failureReason,
  }
}
