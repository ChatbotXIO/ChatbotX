import type { ChannelContactImportLink as ContactImportLink } from "@chatbotx.io/business"
import {
  bulkImportMessages,
  type CoexistActivityUpdate,
  type createHistoricalIdFactory,
  type HistoricalMessage,
} from "@chatbotx.io/business/coexist/historical-message-import"
import {
  type ContactInfoDiscoveryState,
  readDiscoveryPage,
} from "@chatbotx.io/business/contact-info-discovery"
import type { ExtractedContactInfo } from "@chatbotx.io/business/extract-contact"
import type { PullCoexistAdapter } from "./pull-adapter"

/** What writing one page of an Instagram conversation's messages did. */
export type InstagramMessagePageResult = {
  /** How many messages the page held: the next page's `totalSeen` grows by it. */
  messagesRead: number
  importedMessages: number
  skippedMessages: number
  /** The conversation's activity bump for this page; null when nothing was written. */
  activity: CoexistActivityUpdate | null
  /** The discovery state after this write: the caller keeps it for the next one. */
  discovery: ContactInfoDiscoveryState
}

/**
 * Normalizes one Graph page of an Instagram conversation's messages and writes
 * it for a known contact. Shared by the coexist history sync (which resolves
 * the contact from the conversation) and the AhaChat import (which already
 * has the contact). `totalSeen` is the count of messages of the conversation
 * read before these pages, so the "newest 100 are kept" rule spans pages.
 *
 * `pages` are the provider pages in order (several only when the contact was
 * resolved late and earlier pages were buffered). Discovery reads every message
 * of every page, stored or not, once per page, and only what is newly found is
 * written. The returned `discovery` state is valid only once the write
 * succeeded: a throw leaves the caller's state as it was.
 */
export const importInstagramMessagePage = async <Ctx, Conv, Msg>(input: {
  adapter: PullCoexistAdapter<Ctx, Conv, Msg>
  context: Ctx
  aiReadsSyncedHistory: boolean
  workspaceId: string
  runId: string
  link: ContactImportLink
  pages: Msg[][]
  /** The contact's channel id: only its messages are read for a phone or email. */
  peerId: string
  discovery: ContactInfoDiscoveryState
  defaultCountry: string | null
  cutoff: Date
  totalSeen: number
  idFactory: ReturnType<typeof createHistoricalIdFactory>
}): Promise<InstagramMessagePageResult> => {
  const { adapter, context, link } = input
  const historicalMessages: HistoricalMessage[] = []
  const newlyFound: ExtractedContactInfo = {}
  let discovery = input.discovery
  let seen = input.totalSeen
  for (const page of input.pages) {
    for (const message of page) {
      seen += 1
      const historical = adapter.toHistoricalMessage({
        context,
        message,
        cutoff: input.cutoff,
        totalMessagesSeen: seen,
      })
      if (historical) {
        historicalMessages.push(historical)
      }
    }
    const read = readDiscoveryPage({
      state: discovery,
      rows: page.map((message) =>
        adapter.toDiscoveryRow({ context, message, peerId: input.peerId }),
      ),
      cutoff: input.cutoff,
      gaps: { phoneNumber: true, email: true },
      defaultCountry: input.defaultCountry,
    })
    discovery = read.state
    Object.assign(newlyFound, read.newlyFound)
  }

  const imported = await bulkImportMessages({
    workspaceId: input.workspaceId,
    runId: input.runId,
    contactInboxId: link.contactInboxId,
    contactId: link.contactId,
    conversationId: link.conversationId,
    messages: historicalMessages,
    contactEnrichment: newlyFound,
    idFactory: input.idFactory,
  })

  const aiMarkerMessageId = input.aiReadsSyncedHistory
    ? null
    : imported.newestMessageId
  const activity: CoexistActivityUpdate | null =
    imported.newestMessageAt !== null ||
    aiMarkerMessageId !== null ||
    imported.firstCustomerMessageAt !== null
      ? {
          contactInboxId: link.contactInboxId,
          contactId: link.contactId,
          conversationId: link.conversationId,
          newestMessageAt: imported.newestMessageAt,
          oldestMessageAt: imported.oldestMessageAt,
          newestIncomingMessageAt: imported.newestIncomingMessageAt,
          aiMarkerMessageId,
          firstCustomerMessageAt: imported.firstCustomerMessageAt,
        }
      : null
  return {
    messagesRead: seen - input.totalSeen,
    importedMessages: imported.importedMessages,
    skippedMessages: imported.skippedMessages,
    activity,
    discovery,
  }
}
