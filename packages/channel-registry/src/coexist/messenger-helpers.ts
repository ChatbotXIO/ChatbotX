import { extractContactInfo } from "@chatbotx.io/business"
import type { HistoricalMessage } from "@chatbotx.io/business/coexist/historical-message-import"
import {
  isSharesRequestRejected,
  listMessages,
  type MessengerConversation,
  type MessengerHistoryAttachment,
  type MessengerHistoryMessage,
} from "@chatbotx.io/integration-messenger/apis/sync"
import type { BucUsage } from "@chatbotx.io/integration-messenger/apis/usage"
import { recognizeChannelOrder } from "@chatbotx.io/integration-messenger/channel-order"
import { distributedStore } from "@chatbotx.io/redis"
import {
  guessFileTypeFromMimeType,
  type IncomingAttachment,
  type MessageButtonTemplate,
  type MessageTemplateEntity,
} from "@chatbotx.io/sdk"
import { z } from "zod"
import { withInlineRetry } from "../http-retry"
import { logger } from "../logger"

// `withInlineRetry` moved to the channel-neutral `../http-retry`; it is
// re-exported so the coexist importers keep resolving it from here.
export { withInlineRetry } from "../http-retry"

/**
 * `IntegrationMessenger.auth` jsonb shape shared by the coexist historical
 * sync and the Automatic Customer Scan adapter — both need only the access
 * token + optional Graph API version out of it.
 */
export const messengerAuthSchema = z
  .object({
    tokens: z.object({ accessToken: z.string() }).passthrough(),
    metadata: z
      .object({ version: z.string().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough()

/**
 * Resolves the non-Page participant of a Messenger conversation (the
 * customer) and its display name. Shared by coexist historical sync and the
 * contact-scan adapter — both walk the same `/conversations` payload shape.
 */
export const participantSourceId = (
  conv: MessengerConversation,
  pageId: string,
): { sourceId: string; name?: string } | null => {
  const participant = conv.participants?.data?.find(
    (entry) => entry.id !== pageId,
  )
  if (!participant) {
    return null
  }
  return { sourceId: participant.id, name: participant.name }
}

/**
 * Convert one Graph attachment into the SDK shape.
 *
 * `originPath` is intentionally the upstream Facebook CDN URL — the historical
 * importer inserts it as-is, and a follow-up `coexistAttachmentDownload` job
 * mirrors the bytes to object storage and rewrites this column to the S3 path.
 * Returns null when no usable URL is present (placeholder attachments with no
 * `image_data.url` / `video_data.url` / `file_url`).
 */
const toIncomingAttachment = (
  raw: MessengerHistoryAttachment,
): IncomingAttachment | null => {
  const url = raw.image_data?.url ?? raw.video_data?.url ?? raw.file_url ?? null
  if (!url) {
    return null
  }
  const mimeType = raw.mime_type ?? "application/octet-stream"
  const dims = raw.image_data ?? raw.video_data
  return {
    sourceId: raw.id,
    fileType: guessFileTypeFromMimeType(mimeType),
    mimeType,
    originPath: url,
    size: raw.size ?? 0,
    width: dims?.width ?? null,
    height: dims?.height ?? null,
    name: raw.name,
    // Graph sets `image_data` for a photo; an image sent as a file arrives
    // with `file_url` only.
    isPhotoMessage: Boolean(raw.image_data),
  }
}

const extractAttachments = (
  raw: MessengerHistoryMessage,
): IncomingAttachment[] => {
  const data = raw.attachments?.data ?? []
  const out: IncomingAttachment[] = []
  for (const att of data) {
    const incoming = toIncomingAttachment(att)
    if (incoming) {
      out.push(incoming)
    }
  }
  return out
}

/**
 * A Page button-template message (`generic_template`) carries a text title plus
 * a list of call-to-action buttons — not a media URL. We persist it as a text
 * message (`contentType: "text"`, text = title) with the buttons in
 * `contentAttributes` so the inbox renders text + buttons (the same shape used
 * by outgoing Messenger templates). Returns null when there is no template.
 */
const extractButtonTemplate = (
  raw: MessengerHistoryMessage,
): { text: string; contentAttributes: MessageTemplateEntity } | null => {
  const data = raw.attachments?.data ?? []
  for (const att of data) {
    const template = att.generic_template
    if (!template) {
      continue
    }
    const ctas = template.cta ?? []
    const buttons: MessageButtonTemplate[] = ctas.map((cta, index) => {
      const id = `${att.id}-${index}`
      const label = cta.title ?? ""
      if (cta.type === "web_url" && cta.url) {
        return { id, label, buttonType: "url", url: cta.url }
      }
      // Graph omits the postback payload for historical templates; the button is
      // display-only here, so an empty payload is sufficient.
      return { id, label, buttonType: "postback", postback: "" }
    })
    return {
      text: template.title ?? "",
      contentAttributes: {
        type: "template",
        payload: { templateType: "button", buttons },
      },
    }
  }
  return null
}

/** How long a page that refused a `shares` request is read without it. */
const SHARES_SKIP_SECONDS = 6 * 60

const sharesSkipKey = (pageId: string): string =>
  `messenger-history-shares-skip:${pageId}`

/** Best-effort: a Redis error counts as "not remembered". */
const isSharesSkipped = async (pageId: string): Promise<boolean> => {
  try {
    return await distributedStore.exists(sharesSkipKey(pageId))
  } catch (err) {
    logger.warn({ err, pageId }, "[messengerHistory] shares skip check failed")
    return false
  }
}

const rememberSharesSkipped = async (pageId: string): Promise<void> => {
  try {
    await distributedStore.put(sharesSkipKey(pageId), 1, SHARES_SKIP_SECONDS)
  } catch (err) {
    logger.warn({ err, pageId }, "[messengerHistory] shares skip write failed")
  }
}

/**
 * One page of a thread's messages with their `shares`. When Graph refuses that
 * with code 1 or 2, the page is read again at once without `shares` or
 * `locale`, and remembered so the Page's other conversations skip the failing
 * request. Any other error is thrown as before.
 */
const listMessagesPage = async (props: {
  conversationId: string
  accessToken: string
  version?: string
  after?: string
  pageId: string
}): Promise<Awaited<ReturnType<typeof listMessages>>> => {
  const { pageId, ...listProps } = props
  if (!(await isSharesSkipped(pageId))) {
    try {
      return await listMessages({ ...listProps, withShares: true })
    } catch (error) {
      if (!isSharesRequestRejected(error)) {
        throw error
      }
      logger.warn(
        { pageId, conversationId: props.conversationId },
        "[messengerHistory] Graph refused the shares request; reading without it",
      )
      await rememberSharesSkipped(pageId)
    }
  }
  return await listMessages(listProps)
}

const parseApiDate = (value: string | undefined): Date | undefined => {
  if (!value) {
    return
  }
  const date = new Date(value)
  if (Number.isFinite(date.getTime())) {
    return date
  }
}

/**
 * Only store messages whose `created_time` is within this window. Older
 * messages are still scanned for phone/email discovery but not persisted.
 * 90 days ≈ 3 months — matches the product spec.
 */
export const STORE_WINDOW_MS = 90 * 24 * 60 * 60 * 1000

/**
 * Maximum number of message pages to scan beyond the 3-month storage window
 * purely for phone/email discovery. Prevents unbounded Graph API calls when
 * a conversation never contains extractable contact info.
 */
export const MAX_DISCOVERY_PAGES = 10

const WHITESPACE_RE = /\s+/

/**
 * Split a Messenger participant `name` ("Bob Customer") into firstName +
 * lastName. First whitespace token = firstName, remainder = lastName. The split
 * is only a guess (word order differs by language), so `displayName` carries
 * the name as given, trimmed.
 */
export const splitName = (
  raw: string | undefined,
): { firstName?: string; lastName?: string; displayName?: string } => {
  const trimmed = raw?.trim()
  if (!trimmed) {
    return {}
  }
  const idx = trimmed.search(WHITESPACE_RE)
  if (idx < 0) {
    return { firstName: trimmed, displayName: trimmed }
  }
  return {
    firstName: trimmed.slice(0, idx),
    lastName: trimmed.slice(idx).trim() || undefined,
    displayName: trimmed,
  }
}

export type FetchConvMessagesResult = {
  /** Always empty when `onPage` is provided — messages are flushed per page. */
  messages: HistoricalMessage[]
  discovered: { phoneNumber?: string; email?: string }
}

/**
 * Called after each Graph `/messages` page with the messages collected from
 * that page. `discovered` is the live contact-enrichment object mutated by
 * all pages so far — callers may read it inside the callback. Allows the
 * caller to flush to the database incrementally, preventing unbounded
 * in-memory accumulation across many pages.
 */
export type OnMessagePageFn = (
  messages: HistoricalMessage[],
  discovered: { phoneNumber?: string; email?: string },
  /** When each order the Page created on this page was made, stored or not. */
  channelOrderTimes: Date[],
) => Promise<void>

/**
 * Walk `/messages` for one Messenger conversation, paginating with the Graph
 * `after` cursor. Applies three filters:
 *
 *  - `ceiling` (cross-run boundary): messages with `created_time <= ceiling`
 *    were imported by a previous successful run; skipped from both storage
 *    and discovery. Setting `hitOlderBoundary=true` enables the discovery
 *    pagination budget.
 *  - `cutoff` (per-conv 3-month boundary): messages older than cutoff are
 *    skipped from storage but still scanned for phone/email discovery
 *    until `MAX_DISCOVERY_PAGES` is hit or both fields are found.
 *  - `totalMsg <= 100`: keep at least the 100 most recent regardless of
 *    cutoff — a brand-new conversation with no recent activity should still
 *    surface in the inbox UI.
 *
 * When `onPage` is provided, `messages` from each Graph page are flushed via
 * that callback immediately and the returned `messages` array is always empty.
 * When omitted (backward-compat), messages accumulate into the returned array.
 *
 * Discovery reads the customer's messages only: a Page reply often carries the
 * business's own hotline or email, never the contact's.
 *
 * Discovery uses libphonenumber and basic email regex via
 * `extractContactInfo`. Once a field is found we skip its extractor on every
 * subsequent message to avoid the dominant CPU cost.
 */
export const fetchConvMessages = async (props: {
  conversationId: string
  accessToken: string
  version?: string
  cutoff: Date
  ceiling: Date | null
  pageId: string
  defaultCountry: string | null
  applyBucThrottle: (usage: BucUsage | null | undefined) => void
  respectPause: () => Promise<void>
  /** Optional per-page flush callback — called once per Graph page. */
  onPage?: OnMessagePageFn
  /** Most Graph pages read, discovery included (default: no cap). */
  maxPages?: number
}): Promise<FetchConvMessagesResult> => {
  const {
    conversationId,
    accessToken,
    version,
    cutoff,
    ceiling,
    pageId,
    defaultCountry,
    applyBucThrottle,
    respectPause,
    onPage,
    maxPages = Number.POSITIVE_INFINITY,
  } = props

  const messages: HistoricalMessage[] = []
  const discovered: { phoneNumber?: string; email?: string } = {}
  let messageCursor: string | undefined
  let hitOlderBoundary = false
  let discoveryPages = 0
  let pagesRead = 0
  let totalMsg = 0

  while (true) {
    await respectPause()
    const page = await withInlineRetry(() =>
      listMessagesPage({
        conversationId,
        accessToken,
        version,
        after: messageCursor,
        pageId,
      }),
    )
    applyBucThrottle(page.bucUsage)

    // Collect messages for this page only; flush or accumulate below.
    const pageMessages: HistoricalMessage[] = []
    const channelOrderTimes: Date[] = []

    for (const m of page.data as MessengerHistoryMessage[]) {
      const attachments = extractAttachments(m)
      const buttonTemplate = extractButtonTemplate(m)
      const createdAt = parseApiDate(m.created_time)
      const isFromPage = m.from?.id === pageId
      // Only the Page creates an order; its activity is recorded for every one
      // on a fetched page, stored or not (the write is idempotent).
      const order = isFromPage
        ? recognizeChannelOrder({ shares: m.shares })
        : null
      if (order && createdAt) {
        channelOrderTimes.push(createdAt)
      }
      const hasContent = Boolean(
        m.message || attachments.length > 0 || buttonTemplate,
      )
      // Empty placeholder rows carry no signal: skip them, or bulkImportMessages
      // would reject them as effectively empty. An order is such a row too, but
      // it is the message to show.
      if (!(hasContent || order)) {
        continue
      }
      totalMsg++

      if (createdAt && ceiling && createdAt <= ceiling) {
        hitOlderBoundary = true
        continue
      }

      if (m.message && !isFromPage) {
        const needsPhone = !discovered.phoneNumber
        const needsEmail = !discovered.email
        if (needsPhone || needsEmail) {
          const ex = extractContactInfo(m.message, defaultCountry, {
            skipPhone: !needsPhone,
            skipEmail: !needsEmail,
          })
          if (ex.phoneNumber && needsPhone) {
            discovered.phoneNumber = ex.phoneNumber
          }
          if (ex.email && needsEmail) {
            discovered.email = ex.email
          }
        }
      }

      if (!createdAt || createdAt >= cutoff || totalMsg <= 100) {
        pageMessages.push({
          sourceId: m.id,
          messageType: isFromPage ? "outgoing" : "incoming",
          contentType: "text",
          text: m.message || buttonTemplate?.text || "",
          createdAt,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(buttonTemplate
            ? { contentAttributes: buttonTemplate.contentAttributes }
            : {}),
          // Only a message with nothing else to show is stored as the order.
          ...(order && !hasContent
            ? {
                contentAttributes: { type: "channel_order" as const, ...order },
              }
            : {}),
        })
      } else {
        hitOlderBoundary = true
      }
    }

    // Flush this page's messages: either via the per-page callback (M3) or
    // accumulate into the return array for callers that don't provide onPage.
    if (onPage) {
      await onPage(pageMessages, discovered, channelOrderTimes)
    } else {
      for (const msg of pageMessages) {
        messages.push(msg)
      }
    }

    messageCursor = page.after
    pagesRead += 1
    if (!messageCursor || pagesRead >= maxPages) {
      break
    }

    if (hitOlderBoundary) {
      discoveryPages += 1
      if (
        (discovered.phoneNumber && discovered.email) ||
        discoveryPages >= MAX_DISCOVERY_PAGES
      ) {
        break
      }
    }
  }

  return { messages, discovered }
}
