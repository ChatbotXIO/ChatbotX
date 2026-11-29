import type { ChannelPostComment } from "@chatbotx.io/sdk"
import type { CsvCell } from "@chatbotx.io/utils/csv"
import { findEmail } from "@chatbotx.io/utils/find-email"
import {
  findPhoneNumber,
  redactPhoneNumbers,
} from "@chatbotx.io/utils/has-phone-number"
import type { PostCommentItem } from "./comments.service"

/** The kinds that read the comments of posts. */
export const channelPostCommentExportKinds = [
  "comments",
  "phones",
  "emails",
] as const
export type ChannelPostCommentExportKind =
  (typeof channelPostCommentExportKinds)[number]

/**
 * Every column a comment export can write. The key is also the header text of
 * an export written with `headerStyle: "keys"`, so the keys of the default
 * columns are exactly the headers the exports have always had.
 */
export const channelPostExportColumns = [
  "commentId",
  "createdAt",
  "firstCommentAt",
  "post",
  "customer",
  "senderId",
  "hidden",
  "text",
  "email",
  "tags",
  "hasPhone",
  "phone",
  "conversationLink",
  "assignee",
] as const
export type ChannelPostExportColumn = (typeof channelPostExportColumns)[number]

/**
 * Most tags one export may filter by. Lives here, a module with no server
 * imports, so the builder's client code can cap its picker at the same number.
 */
export const MAX_EXPORT_TAG_FILTERS = 20

/** Where the comments of an export are read from. */
const channelPostExportSources = ["stored", "channel"] as const
export type ChannelPostExportSource = (typeof channelPostExportSources)[number]

/** What a stored row's value getters may read besides the comment itself. */
export type StoredColumnContext = {
  /** Name of the member the comment's thread is assigned to; `null` when none or not asked for. */
  assigneeName: string | null
  /** The contact's email; `null` when the caller may not see it or the contact has none. */
  contactEmail: string | null
  /** Link to the comment's conversation in the inbox; `null` when not asked for. */
  conversationLink: string | null
  kind: ChannelPostCommentExportKind
  /** What the file calls the post (its caption, else its channel id). */
  postLabel: string
}

/** What a channel row's value getters may read besides the comment itself. */
export type ChannelColumnContext = {
  /** May the caller see phone numbers? Without it the text is masked, like the stored read. */
  canViewEmailAndPhone: boolean
  kind: ChannelPostCommentExportKind
  postLabel: string
}

type ColumnDefinition = {
  kinds: readonly ChannelPostCommentExportKind[]
  /** The column lists contact data: refused to a caller who may not view email and phone. */
  requiresEmailAndPhone: boolean
  /** Shows the comment text unmasked to a caller who may view phone numbers. */
  revealsContactText?: boolean
  /** Value of a comment read from the message table; absent: the column is not offered for that source. */
  stored?: (comment: PostCommentItem, context: StoredColumnContext) => CsvCell
  /** Value of a comment read from the channel's API; absent: the column is not offered for that source. */
  channel?: (
    comment: ChannelPostComment,
    context: ChannelColumnContext,
  ) => CsvCell
}

// ── Values read from the message table ──────────────────────────────────────

/** The customer's name, or the page's own name for a reply the page sent. */
const storedCustomer = (comment: PostCommentItem): string =>
  comment.page?.name ?? comment.author?.name ?? comment.author?.id ?? ""

/** A page reply carries no phone of its own: the contact's number belongs to the customer. */
const storedContactPhone = (comment: PostCommentItem): string =>
  comment.sender === "page" ? "" : (comment.author?.phoneNumber ?? "")

/** A comment's contact phone, else the number the customer wrote in the comment. */
export const storedPhone = (comment: PostCommentItem): string =>
  comment.author?.phoneNumber ?? findPhoneNumber(comment.text ?? "") ?? ""

/** The contact's email, else the first address written in the comment, lowercased. */
export const storedEmail = (
  comment: PostCommentItem,
  context: Pick<StoredColumnContext, "contactEmail">,
): string | null => {
  const email = context.contactEmail ?? findEmail(comment.text ?? "")
  return email === null ? null : email.toLowerCase()
}

const TAG_SEPARATOR = "; "

// ── Values read from the channel ────────────────────────────────────────────

const channelCustomer = (comment: ChannelPostComment): string =>
  comment.author.name ?? comment.author.id ?? ""

/** `true`/`false` when the channel says; blank when it does not (never a guessed "false"). */
const hiddenCell = (hidden: boolean | null): string => {
  if (hidden === null) {
    return ""
  }
  return hidden ? "true" : "false"
}

/** The text as the caller may see it: phone numbers masked without the permission. */
const channelText = (
  comment: ChannelPostComment,
  context: Pick<ChannelColumnContext, "canViewEmailAndPhone">,
): string =>
  context.canViewEmailAndPhone ? comment.text : redactPhoneNumbers(comment.text)

const channelCreatedAt = (comment: ChannelPostComment): string =>
  comment.createdAt?.toISOString() ?? ""

const bool = (value: boolean): string => (value ? "true" : "false")

/**
 * The strategy of each column: the kinds it belongs to, whether it needs the
 * email-and-phone permission, and how its value is read from a stored or a
 * channel comment. A column with no `channel` getter is stored-only.
 */
export const CHANNEL_POST_EXPORT_COLUMNS: Record<
  ChannelPostExportColumn,
  ColumnDefinition
> = {
  assignee: {
    kinds: channelPostCommentExportKinds,
    requiresEmailAndPhone: true,
    stored: (_comment, context) => context.assigneeName ?? "",
  },
  commentId: {
    kinds: ["comments"],
    requiresEmailAndPhone: false,
    channel: (comment) => comment.id,
    stored: (comment) => comment.commentId ?? "",
  },
  conversationLink: {
    kinds: channelPostCommentExportKinds,
    requiresEmailAndPhone: true,
    stored: (_comment, context) => context.conversationLink ?? "",
  },
  createdAt: {
    kinds: ["comments"],
    requiresEmailAndPhone: false,
    channel: channelCreatedAt,
    stored: (comment) => comment.createdAt.toISOString(),
  },
  customer: {
    kinds: channelPostCommentExportKinds,
    requiresEmailAndPhone: false,
    channel: channelCustomer,
    stored: storedCustomer,
  },
  email: {
    kinds: ["comments", "emails"],
    requiresEmailAndPhone: true,
    channel: (comment, context) =>
      context.canViewEmailAndPhone && comment.fromOwner !== true
        ? (findEmail(comment.text)?.toLowerCase() ?? "")
        : "",
    stored: (comment, context) =>
      comment.sender === "contact" ? (storedEmail(comment, context) ?? "") : "",
  },
  firstCommentAt: {
    kinds: ["phones", "emails"],
    requiresEmailAndPhone: false,
    channel: channelCreatedAt,
    stored: (comment) => comment.createdAt.toISOString(),
  },
  hasPhone: {
    kinds: ["comments"],
    requiresEmailAndPhone: false,
    // Derived from the text as the caller sees it (masked without the permission).
    revealsContactText: true,
    channel: (comment, context) =>
      bool(findPhoneNumber(channelText(comment, context)) !== null),
    stored: (comment) =>
      bool(comment.sender === "contact" && storedPhone(comment) !== ""),
  },
  hidden: {
    kinds: ["comments"],
    requiresEmailAndPhone: false,
    channel: (comment) => hiddenCell(comment.hidden),
    stored: (comment) => bool(comment.hidden),
  },
  phone: {
    kinds: ["comments", "phones"],
    requiresEmailAndPhone: true,
    channel: (comment, context) => {
      if (context.kind === "comments") {
        return context.canViewEmailAndPhone
          ? (findPhoneNumber(channelText(comment, context)) ?? "")
          : ""
      }
      return findPhoneNumber(comment.text) ?? ""
    },
    stored: (comment, context) =>
      context.kind === "comments"
        ? storedContactPhone(comment)
        : storedPhone(comment),
  },
  post: {
    kinds: channelPostCommentExportKinds,
    requiresEmailAndPhone: false,
    channel: (_comment, context) => context.postLabel,
    stored: (_comment, context) => context.postLabel,
  },
  senderId: {
    kinds: channelPostCommentExportKinds,
    requiresEmailAndPhone: false,
    channel: (comment) =>
      comment.fromOwner === true ? "" : (comment.author.id ?? ""),
    stored: (comment) =>
      comment.sender === "page" ? "" : (comment.author?.id ?? ""),
  },
  tags: {
    kinds: channelPostCommentExportKinds,
    requiresEmailAndPhone: false,
    stored: (comment) =>
      comment.author?.tags.map((tag) => tag.name).join(TAG_SEPARATOR) ?? "",
  },
  text: {
    kinds: ["comments"],
    requiresEmailAndPhone: false,
    revealsContactText: true,
    channel: channelText,
    stored: (comment) => comment.text,
  },
}

/**
 * The columns each kind writes when the caller picks none: its CSV header
 * since the exports existed, in the same order.
 */
export const DEFAULT_EXPORT_COLUMNS: Record<
  ChannelPostCommentExportKind,
  readonly ChannelPostExportColumn[]
> = {
  comments: ["createdAt", "post", "customer", "phone", "text", "hidden"],
  emails: ["customer", "email", "firstCommentAt", "post"],
  phones: ["customer", "phone", "firstCommentAt", "post"],
}

/** Whether the column can be written for `kind` from `source`. */
export const isColumnSupported = (
  column: ChannelPostExportColumn,
  kind: ChannelPostCommentExportKind,
  source: ChannelPostExportSource,
): boolean => {
  const definition = CHANNEL_POST_EXPORT_COLUMNS[column]
  return definition.kinds.includes(kind) && definition[source] !== undefined
}

/** Whether a column of the selection needs the email-and-phone permission. */
export const hasProtectedColumn = (
  columns: readonly ChannelPostExportColumn[],
): boolean =>
  columns.some(
    (column) => CHANNEL_POST_EXPORT_COLUMNS[column].requiresEmailAndPhone,
  )

/** Whether the file may hold contact data for a caller who may view it. */
export const hasContactDataColumn = (
  columns: readonly ChannelPostExportColumn[],
): boolean =>
  columns.some((column) => {
    const definition = CHANNEL_POST_EXPORT_COLUMNS[column]
    return definition.requiresEmailAndPhone || definition.revealsContactText
  })

/** The cells of one stored comment, in the order of `columns`. */
export const storedCells = (
  columns: readonly ChannelPostExportColumn[],
  comment: PostCommentItem,
  context: StoredColumnContext,
): CsvCell[] =>
  columns.map(
    (column) =>
      CHANNEL_POST_EXPORT_COLUMNS[column].stored?.(comment, context) ?? "",
  )

/** The cells of one channel comment, in the order of `columns`. */
export const channelCells = (
  columns: readonly ChannelPostExportColumn[],
  comment: ChannelPostComment,
  context: ChannelColumnContext,
): CsvCell[] =>
  columns.map(
    (column) =>
      CHANNEL_POST_EXPORT_COLUMNS[column].channel?.(comment, context) ?? "",
  )
