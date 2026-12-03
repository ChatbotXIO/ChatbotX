import type { AiReplyWatchOutcome } from "@chatbotx.io/database/partials"
import { contactInboxAiReplyWatchRepository } from "@chatbotx.io/database/repositories"
import { validationException } from "../errors"
import {
  NO_REPLY_CHATS_DEFAULT_LIMIT,
  NO_REPLY_CHATS_MAX_LIMIT,
} from "./constants"
import { type ReplyMonitoring, readReplyMonitoring } from "./reply-monitoring"
import { AUTO_TAKEN_RETENTION_MS } from "./reply-watch"
import { type MetaBusinessAgentRequest, requireTarget } from "./runtime"

/** What the setup summary and the panel show about "no reply seen". */
export type NoReplySeen = {
  pending: number
  autoTaken7d: number
  flagged: number
  monitoring: ReplyMonitoring
}

type NoReplyRequest = Pick<MetaBusinessAgentRequest, "workspaceId" | "inboxId">

/** Stored data only (the partial index and the snapshot): no provider call. */
export const getNoReplySeen = async (
  request: NoReplyRequest,
  now: Date = new Date(),
): Promise<NoReplySeen> => {
  const [counts, monitoring] = await Promise.all([
    contactInboxAiReplyWatchRepository.countByOutcome({
      workspaceId: request.workspaceId,
      inboxId: request.inboxId,
      autoTakenSince: new Date(now.getTime() - AUTO_TAKEN_RETENTION_MS),
    }),
    readReplyMonitoring(request, now),
  ])
  return {
    pending: counts.pending,
    autoTaken7d: counts.autoTaken,
    flagged: counts.flagged,
    monitoring,
  }
}

export type NoReplyChat = {
  contactInboxId: string
  contactId: string
  outcome: AiReplyWatchOutcome
  /** When the first unanswered message arrived. */
  since: Date | null
}

export type NoReplyChatPage = {
  items: NoReplyChat[]
  /** The cursor of the next page; `null` on the last one. */
  nextCursor: string | null
}

export type ListNoReplyChatsInput = {
  /** Only this outcome; absent = all three. */
  outcome?: AiReplyWatchOutcome
  /** The previous page's `nextCursor`. */
  cursor?: string
  limit?: number
  now?: Date
}

const ALL_OUTCOMES: readonly AiReplyWatchOutcome[] = [
  "pending",
  "autoTaken",
  "flagged",
]

const DIGITS_ONLY = /^\d+$/

/**
 * Keyset-paged (by contact inbox id) and bounded: it reads the partial index of
 * rows with an outcome, a page at a time. `autoTaken` rows older than 7 days are
 * not listed, whether or not the retention sweep cleared them yet.
 */
export const listNoReplyChats = async (
  request: NoReplyRequest,
  input: ListNoReplyChatsInput = {},
): Promise<NoReplyChatPage> => {
  if (input.cursor !== undefined && !DIGITS_ONLY.test(input.cursor)) {
    throw validationException("cursor", "The cursor is not valid")
  }
  const limit = Math.min(
    Math.max(input.limit ?? NO_REPLY_CHATS_DEFAULT_LIMIT, 1),
    NO_REPLY_CHATS_MAX_LIMIT,
  )
  const now = input.now ?? new Date()
  const rows = await contactInboxAiReplyWatchRepository.listByOutcome({
    workspaceId: request.workspaceId,
    inboxId: request.inboxId,
    outcomes: input.outcome ? [input.outcome] : ALL_OUTCOMES,
    autoTakenSince: new Date(now.getTime() - AUTO_TAKEN_RETENTION_MS),
    afterId: input.cursor,
    limit: limit + 1,
  })
  const page = rows.slice(0, limit)
  const items = page.flatMap((row): NoReplyChat[] =>
    row.aiReplyWatchOutcome
      ? [
          {
            contactInboxId: row.id,
            contactId: row.contactId,
            outcome: row.aiReplyWatchOutcome,
            since: row.aiReplyWatchSince,
          },
        ]
      : [],
  )
  return {
    items,
    nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
  }
}

/** The same page for an inbox of the workspace on a supported channel: any other inbox is "not found". */
const listInboxNoReplyChats = async (
  request: MetaBusinessAgentRequest,
  input: ListNoReplyChatsInput = {},
): Promise<NoReplyChatPage> => {
  await requireTarget(request)
  return await listNoReplyChats(request, input)
}

export const metaBusinessAgentNoReplyOperations = {
  listNoReplyChats: listInboxNoReplyChats,
}
