import { ChatbotXException } from "../errors"

import {
  type ChannelPostCommentExportKind as CommentKind,
  channelPostCommentExportKinds as commentKinds,
  DEFAULT_EXPORT_COLUMNS,
} from "./export-columns"

// Defined in export-columns (which this file imports) so the two never import each other.
export {
  type ChannelPostCommentExportKind,
  channelPostCommentExportKinds,
} from "./export-columns"

/**
 * `comments`, `phones` and `emails` read the comments of the given posts;
 * `rows` writes the post list itself (one row per post) for a set of list
 * filters.
 */
export const channelPostExportKinds = [...commentKinds, "rows"] as const
export type ChannelPostExportKind = (typeof channelPostExportKinds)[number]

/** Narrows a stored kind string to a comment kind (from the same list as the type). */
export const isChannelPostCommentExportKind = (
  kind: string | undefined,
): kind is CommentKind =>
  (commentKinds as readonly string[]).includes(kind ?? "")

type ChannelPostExportKindConfig = {
  header: readonly string[]
  /** The kind lists contact data: refused to a caller who may not view email and phone. */
  requiresEmailAndPhone: boolean
}

export const ROWS_HEADER = [
  "publishedAt",
  "channel",
  "page",
  "type",
  "text",
  "comments",
  "reactions",
  "shares",
  "phones",
  "topics",
  "author",
  "link",
  "externalPostId",
] as const

/** Per kind: its CSV header and the permission it needs. */
export const CHANNEL_POST_EXPORT_KINDS: Record<
  ChannelPostExportKind,
  ChannelPostExportKindConfig
> = {
  comments: {
    header: DEFAULT_EXPORT_COLUMNS.comments,
    requiresEmailAndPhone: false,
  },
  emails: {
    header: DEFAULT_EXPORT_COLUMNS.emails,
    requiresEmailAndPhone: true,
  },
  phones: {
    header: DEFAULT_EXPORT_COLUMNS.phones,
    requiresEmailAndPhone: true,
  },
  rows: { header: ROWS_HEADER, requiresEmailAndPhone: false },
}

/** The refusal of a kind the caller may not export: contact data needs the email-and-phone permission. */
export const forbiddenException = (): ChatbotXException =>
  new ChatbotXException(
    "Phone numbers and emails are not available to this caller.",
    "FORBIDDEN",
    403,
  )

/** Whether a caller may export `kind`: contact data needs the email-and-phone permission. */
export const mayExportKind = (
  kind: ChannelPostExportKind,
  canViewEmailAndPhone: boolean,
): boolean =>
  canViewEmailAndPhone || !CHANNEL_POST_EXPORT_KINDS[kind].requiresEmailAndPhone
