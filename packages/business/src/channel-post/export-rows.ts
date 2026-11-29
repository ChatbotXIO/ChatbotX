import type { ChannelPostComment } from "@chatbotx.io/sdk"
import type { CsvCell } from "@chatbotx.io/utils/csv"
import { findEmail } from "@chatbotx.io/utils/find-email"
import { findPhoneNumber } from "@chatbotx.io/utils/has-phone-number"
import type { PostCommentItem } from "./comments.service"
import {
  type ChannelPostExportColumn,
  channelCells,
  storedCells,
  storedEmail,
  storedPhone,
} from "./export-columns"
import type { ChannelPostCommentExportKind } from "./export-kinds"
import type { ChannelPostExportDedupe } from "./export-options"

/**
 * What one comment adds to an export. `key` is the value the export
 * deduplicates on (`null`: every comment is a row); `at` is when the comment
 * was written, so the row kept for a key is the one of its first comment.
 */
export type ExportRow = {
  at: Date | null
  key: string | null
  row: CsvCell[]
}

/**
 * Which comment becomes a row and what it deduplicates on: `key` is what the
 * kind has always kept one row per, `valueKey` the phone number or email
 * address itself (`byValue`). Both `null` for a kind that writes every comment.
 */
type ExportEntry = { key: string | null; valueKey: string | null }

/** The key a row deduplicates on under `dedupe`. */
const DEDUPE_KEYS: Record<
  ChannelPostExportDedupe,
  (entry: ExportEntry) => string | null
> = {
  byValue: (entry) => entry.valueKey,
  kindDefault: (entry) => entry.key,
  none: () => null,
}

const EVERY_COMMENT: ExportEntry = { key: null, valueKey: null }

// ── Source `stored`: comments read from the message table ───────────────────

type StoredRowContext = {
  /** Name of the member the comment's thread is assigned to, when the column is asked for. */
  assigneeName?: string | null
  /** The contact's email; `null` when the caller may not see it or the contact has none. */
  contactEmail: string | null
  /** Link to the comment's conversation, when the column is asked for. */
  conversationLink?: string | null
  /** What the file calls the post (its caption, else its channel id). */
  postLabel: string
}

type StoredRowBuilder = (
  comment: PostCommentItem,
  context: StoredRowContext,
) => ExportRow | null

/** Only a customer's comment counts for contact data: a page reply is not their number or email. */
const STORED_ENTRIES: Record<
  ChannelPostCommentExportKind,
  (comment: PostCommentItem, context: StoredRowContext) => ExportEntry | null
> = {
  comments: () => EVERY_COMMENT,
  emails: (comment, context) => {
    const email = storedEmail(comment, context)
    if (comment.sender !== "contact" || email === null) {
      return null
    }
    return { key: email, valueKey: email }
  },
  phones: (comment) => {
    if (comment.sender !== "contact") {
      return null
    }
    const key = comment.author?.id ?? comment.id
    return { key, valueKey: storedPhone(comment) || key }
  },
}

/** The row builder of a stored export: the kind's comments, the columns in order, the dedupe key. */
export const createStoredRowBuilder = (
  kind: ChannelPostCommentExportKind,
  columns: readonly ChannelPostExportColumn[],
  dedupe: ChannelPostExportDedupe = "kindDefault",
): StoredRowBuilder => {
  const pickKey = DEDUPE_KEYS[dedupe]
  return (comment, context) => {
    const entry = STORED_ENTRIES[kind](comment, context)
    if (entry === null) {
      return null
    }
    return {
      at: comment.createdAt,
      key: pickKey(entry),
      row: storedCells(columns, comment, {
        assigneeName: context.assigneeName ?? null,
        contactEmail: context.contactEmail,
        conversationLink: context.conversationLink ?? null,
        kind,
        postLabel: context.postLabel,
      }),
    }
  }
}

// ── Source `channel`: comments read from the channel's own API ──────────────

type ChannelRowContext = {
  /** May the caller see phone numbers? Without it the text is masked, like the stored read. */
  canViewEmailAndPhone: boolean
  postLabel: string
}

type ChannelRowBuilder = (
  comment: ChannelPostComment,
  context: ChannelRowContext,
) => ExportRow | null

/**
 * The channel's API has no contact phone or email: `phones` and `emails` hold
 * only what was typed in a comment, and a reply the page's own account wrote
 * is skipped.
 */
const CHANNEL_ENTRIES: Record<
  ChannelPostCommentExportKind,
  (comment: ChannelPostComment) => ExportEntry | null
> = {
  comments: () => EVERY_COMMENT,
  emails: (comment) => {
    const found = comment.fromOwner === true ? null : findEmail(comment.text)
    if (found === null) {
      return null
    }
    const email = found.toLowerCase()
    return { key: email, valueKey: email }
  },
  phones: (comment) => {
    const phone =
      comment.fromOwner === true ? null : findPhoneNumber(comment.text)
    return phone === null ? null : { key: phone, valueKey: phone }
  },
}

/** The row builder of a channel export: the kind's comments, the columns in order, the dedupe key. */
export const createChannelRowBuilder = (
  kind: ChannelPostCommentExportKind,
  columns: readonly ChannelPostExportColumn[],
  dedupe: ChannelPostExportDedupe = "kindDefault",
): ChannelRowBuilder => {
  const pickKey = DEDUPE_KEYS[dedupe]
  return (comment, context) => {
    const entry = CHANNEL_ENTRIES[kind](comment)
    if (entry === null) {
      return null
    }
    return {
      at: comment.createdAt,
      key: pickKey(entry),
      row: channelCells(columns, comment, { ...context, kind }),
    }
  }
}

/**
 * Keeps, per key, the row of the earliest comment (a comment with no time
 * counts as the latest).
 */
export const keepEarliestRow = (
  rows: Map<string, ExportRow>,
  entry: ExportRow & { key: string },
): void => {
  const kept = rows.get(entry.key)
  const isEarlier =
    kept !== undefined &&
    entry.at !== null &&
    (kept.at === null || entry.at < kept.at)
  if (kept === undefined || isEarlier) {
    rows.set(entry.key, entry)
  }
}
