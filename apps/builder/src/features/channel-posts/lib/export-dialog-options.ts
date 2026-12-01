import type {
  ChannelPostExportColumn,
  ChannelPostExportOptions,
} from "@chatbotx.io/business"
import {
  CHANNEL_POST_EXPORT_COLUMNS,
  type ChannelPostExportSource,
  DEFAULT_EXPORT_COLUMNS,
  isColumnSupported,
} from "@chatbotx.io/business/channel-post/export-columns"
import type { Locale } from "@chatbotx.io/utils/ui-locale"
import type { PostsExportKind } from "./posts-list-input"

/** Where the dialog reads the comments from. */
export type PostExportSource = ChannelPostExportSource

/** One column the dialog can offer, its flags read from the business column map. */
type ExportColumnEntry = {
  column: ChannelPostExportColumn
  /** Needs the email-and-phone permission. */
  isProtected: boolean
  /** Only the stored comments carry it; a read from the channel has no value. */
  isStoredOnly: boolean
}

/**
 * The columns each kind lists, in the order of the picker (the only thing the
 * UI owns here). Whether a column exists for a kind and source is read from
 * the business column map, so the two cannot drift.
 */
const PICKER_ORDER: Record<
  PostsExportKind,
  readonly ChannelPostExportColumn[]
> = {
  comments: [
    "commentId",
    "createdAt",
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
  ],
  emails: [
    "customer",
    "email",
    "firstCommentAt",
    "post",
    "senderId",
    "tags",
    "conversationLink",
    "assignee",
  ],
  phones: [
    "phone",
    "customer",
    "firstCommentAt",
    "post",
    "senderId",
    "tags",
    "conversationLink",
    "assignee",
  ],
}

/** The columns each kind offers from the stored comments, with their flags. */
export const exportColumnCatalog = (
  kind: PostsExportKind,
): ExportColumnEntry[] =>
  PICKER_ORDER[kind]
    .filter((column) => isColumnSupported(column, kind, "stored"))
    .map((column) => ({
      column,
      isProtected: CHANNEL_POST_EXPORT_COLUMNS[column].requiresEmailAndPhone,
      isStoredOnly: !isColumnSupported(column, kind, "channel"),
    }))

/** The pre-selected columns: the kind's own columns; phone numbers pre-select the single phone column (as in v1), the others stay pickable. */
const DEFAULT_COLUMNS: Record<
  PostsExportKind,
  readonly ChannelPostExportColumn[]
> = {
  ...DEFAULT_EXPORT_COLUMNS,
  phones: ["phone"],
}

/** Whether a kind can drop repeated phone numbers or emails (a comment export has no value to deduplicate on). */
export const kindHasDedupe = (
  kind: PostsExportKind,
): kind is Exclude<PostsExportKind, "comments"> => kind !== "comments"

/** What decides which columns are offered: the kind, where the comments are read from, and the permission. */
type ExportColumnScope = {
  canViewContactData: boolean
  kind: PostsExportKind
  source: PostExportSource
}

/** The columns the picker offers for this scope. */
export const availableExportColumns = (
  scope: ExportColumnScope,
): ExportColumnEntry[] =>
  exportColumnCatalog(scope.kind).filter(
    (item) =>
      (scope.canViewContactData || !item.isProtected) &&
      (scope.source === "stored" || !item.isStoredOnly),
  )

const availableColumnSet = (
  scope: ExportColumnScope,
): Set<ChannelPostExportColumn> =>
  new Set(availableExportColumns(scope).map((item) => item.column))

/** Keeps the picked columns, in order, that the kind, source and permission still offer. */
export const keepAvailableColumns = (
  columns: readonly ChannelPostExportColumn[],
  scope: ExportColumnScope,
): ChannelPostExportColumn[] => {
  const available = availableColumnSet(scope)
  return columns.filter((column) => available.has(column))
}

/** The pre-selected columns among the available ones. */
export const defaultExportColumns = (
  scope: ExportColumnScope,
): ChannelPostExportColumn[] =>
  keepAvailableColumns(DEFAULT_COLUMNS[scope.kind], scope)

/**
 * The columns after the picker changed to `visible`: the new picks, then the
 * earlier picks the current source hides (stored-only columns while reading
 * from the channel), so switching back restores them.
 */
export const mergePickedColumns = (
  previous: readonly ChannelPostExportColumn[],
  visible: readonly ChannelPostExportColumn[],
  scope: ExportColumnScope,
): ChannelPostExportColumn[] => {
  const available = availableColumnSet(scope)
  return [
    ...visible,
    ...previous.filter(
      (column) => !(available.has(column) || visible.includes(column)),
    ),
  ]
}

/**
 * The options the dialog sends. Always translated headers in the UI language.
 * "Remove duplicates" on is one row per phone number or email address
 * (`byValue`); off is one row per comment (`none`). A comment export keeps
 * its own default. Tags only filter the stored comments.
 */
export const buildExportOptions = (input: {
  columns: readonly ChannelPostExportColumn[]
  dedupe: boolean
  kind: PostsExportKind
  locale: Locale
  source: PostExportSource
  tagIds: readonly string[]
}): ChannelPostExportOptions => ({
  columns: [...input.columns],
  ...(kindHasDedupe(input.kind)
    ? { dedupe: input.dedupe ? ("byValue" as const) : ("none" as const) }
    : {}),
  headerStyle: "labels",
  locale: input.locale,
  ...(input.source === "stored" && input.tagIds.length > 0
    ? { tagIds: [...input.tagIds] }
    : {}),
})
