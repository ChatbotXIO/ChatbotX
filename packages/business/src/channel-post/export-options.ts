import { zodBigintIdAsString } from "@chatbotx.io/utils"
import { type Locale, locales } from "@chatbotx.io/utils/ui-locale"
import {
  type ExportChannelPostCommentsDedupe,
  exportChannelPostCommentsDedupes,
} from "@chatbotx.io/worker-config"
import { z } from "zod"
import { validationException } from "../errors"
import {
  type ChannelPostExportColumn,
  type ChannelPostExportSource,
  channelPostExportColumns,
  DEFAULT_EXPORT_COLUMNS,
  hasContactDataColumn,
  hasProtectedColumn,
  isColumnSupported,
  MAX_EXPORT_TAG_FILTERS,
} from "./export-columns"
import type { ChannelPostCommentExportKind } from "./export-kinds"
import { forbiddenException } from "./export-kinds"

/** `keys` writes the column keys as the header (today's header); `labels` writes translated names. */
export const channelPostExportHeaderStyles = ["keys", "labels"] as const
export type ChannelPostExportHeaderStyle =
  (typeof channelPostExportHeaderStyles)[number]

/**
 * How rows are deduplicated: `kindDefault` is what each kind has always done
 * (stored phones per contact, channel phones per number, emails per address,
 * comments none); `byValue` keeps one row per phone number or email address;
 * `none` writes one row per comment.
 */
export const channelPostExportDedupes = exportChannelPostCommentsDedupes
export type ChannelPostExportDedupe = ExportChannelPostCommentsDedupe

/** The dedupes each kind accepts: a comment export has no value to deduplicate on. */
const DEDUPES_BY_KIND: Record<
  ChannelPostCommentExportKind,
  readonly ChannelPostExportDedupe[]
> = {
  comments: ["kindDefault", "none"],
  emails: channelPostExportDedupes,
  phones: channelPostExportDedupes,
}

/**
 * The optional shape of a comment export, shared by the public API, the
 * session procedures and the job. Every field is optional; an export given
 * none of them is byte-identical to the export that existed before.
 */
export const channelPostExportOptionsSchema = z.object({
  columns: z
    .array(z.enum(channelPostExportColumns))
    .optional()
    .describe(
      "The columns to write, in order, no repeats. Each kind and source offers its own subset (422 `columns` otherwise). Default: the kind's own columns. `phone`, `email`, `conversationLink` and `assignee` need permission to view phone numbers and emails (403).",
    ),
  dedupe: z
    .enum(channelPostExportDedupes)
    .optional()
    .describe(
      "`kindDefault` (default): stored phones one row per contact, channel phones one per number, emails one per address, comments every comment. `byValue`: one row per phone number or email address (`phones`, `emails`). `none`: one row per comment.",
    ),
  headerStyle: z
    .enum(channelPostExportHeaderStyles)
    .optional()
    .describe(
      "`keys` (default): the header holds the column keys. `labels`: translated column names, in `locale`.",
    ),
  locale: z
    .enum(locales)
    .optional()
    .describe(
      "Language of the `labels` header. Default: the workspace language, else `en`.",
    ),
  tagIds: z
    .array(zodBigintIdAsString())
    .max(MAX_EXPORT_TAG_FILTERS)
    .optional()
    .describe(
      `Only comments of contacts that have ALL these tags (at most ${MAX_EXPORT_TAG_FILTERS}); comments without a contact are left out. Only for comments read from the stored data (422 \`tagIds\` for a read from the channel).`,
    ),
})
export type ChannelPostExportOptions = z.infer<
  typeof channelPostExportOptionsSchema
>

/** What an export writes once its options are checked and defaults applied. */
export type ResolvedChannelPostExportOptions = {
  columns: ChannelPostExportColumn[]
  dedupe: ChannelPostExportDedupe
  headerStyle: ChannelPostExportHeaderStyle
  /** The language of a `labels` header; `null` for `keys`. */
  locale: Locale | null
  /** The caller named the columns (so protected ones are checked against the permission). */
  selectsColumns: boolean
  tagIds: string[]
  /** Nothing differs from an export given no options: it takes the unchanged path. */
  isDefault: boolean
}

const hasDuplicates = (values: readonly string[]): boolean =>
  new Set(values).size !== values.length

const sameList = (
  first: readonly string[],
  second: readonly string[],
): boolean =>
  first.length === second.length &&
  first.every((value, index) => value === second[index])

const resolveColumns = (
  kind: ChannelPostCommentExportKind,
  source: ChannelPostExportSource,
  requested: ChannelPostExportColumn[] | undefined,
): ChannelPostExportColumn[] => {
  if (requested === undefined) {
    return [...DEFAULT_EXPORT_COLUMNS[kind]]
  }
  if (requested.length === 0) {
    throw validationException("columns", "Pick at least one column.")
  }
  if (hasDuplicates(requested)) {
    throw validationException("columns", "A column may be picked only once.")
  }
  const unsupported = requested.find(
    (column) => !isColumnSupported(column, kind, source),
  )
  if (unsupported) {
    throw validationException(
      "columns",
      `The column "${unsupported}" is not available for ${kind} read from the ${source === "stored" ? "stored comments" : "channel"}.`,
    )
  }
  return [...requested]
}

/**
 * Checks `options` for `kind` and `source` and applies the defaults. Throws a
 * 422 naming the field for an empty, repeated or unsupported column, a dedupe
 * the kind does not have, or tags on a read from the channel.
 */
export const resolveExportOptions = (input: {
  kind: ChannelPostCommentExportKind
  options?: ChannelPostExportOptions
  source: ChannelPostExportSource
}): ResolvedChannelPostExportOptions => {
  const { kind, options, source } = input
  const columns = resolveColumns(kind, source, options?.columns)
  const dedupe = options?.dedupe ?? "kindDefault"
  if (!DEDUPES_BY_KIND[kind].includes(dedupe)) {
    throw validationException(
      "dedupe",
      `The dedupe "${dedupe}" is not available for ${kind}.`,
    )
  }
  const tagIds = Array.from(new Set(options?.tagIds ?? []))
  if (tagIds.length > 0 && source === "channel") {
    throw validationException(
      "tagIds",
      "Tags filter the stored comments only; the channel keeps no tags of a customer.",
    )
  }
  const headerStyle = options?.headerStyle ?? "keys"
  return {
    columns,
    dedupe,
    headerStyle,
    isDefault:
      headerStyle === "keys" &&
      dedupe === "kindDefault" &&
      tagIds.length === 0 &&
      sameList(columns, DEFAULT_EXPORT_COLUMNS[kind]),
    locale: headerStyle === "labels" ? (options?.locale ?? "en") : null,
    selectsColumns: options?.columns !== undefined,
    tagIds,
  }
}

/**
 * Refuses (403) columns that list contact data to a caller who may not view
 * it. Only columns the caller picked are checked: the default columns of
 * `comments` carry a phone that is blank without the permission, as before.
 */
export const assertMayExportColumns = (
  resolved: ResolvedChannelPostExportOptions,
  canViewEmailAndPhone: boolean,
): void => {
  if (
    resolved.selectsColumns &&
    !canViewEmailAndPhone &&
    hasProtectedColumn(resolved.columns)
  ) {
    throw forbiddenException()
  }
}

/**
 * Whether the file holds contact data the requester was allowed to see: only
 * for a caller who may view it, and only when a column can carry it.
 */
export const exportContainsContactData = (
  resolved: ResolvedChannelPostExportOptions,
  canViewEmailAndPhone: boolean,
  kindListsContactData: boolean,
): boolean =>
  canViewEmailAndPhone &&
  (kindListsContactData || hasContactDataColumn(resolved.columns))

/** Whether rows are held in memory and deduplicated (`true`) or written as they arrive. */
export const isDistinctExport = (
  kind: ChannelPostCommentExportKind,
  dedupe: ChannelPostExportDedupe,
): boolean => kind !== "comments" && dedupe !== "none"

const toHex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")

/**
 * A digest of what an export selects, for its start lock: post ids and tag ids
 * sorted and deduplicated, the column order kept, the header style (and locale
 * for labels), the dedupe and the source. Two starts with the same selection
 * share a run; any difference is another run. Web Crypto, so this module stays
 * free of Node-only imports.
 */
export const exportSelectionDigest = async (input: {
  /** May the caller view email and phone? A masked and an unmasked run never share a lock. */
  canViewEmailAndPhone: boolean
  containsContactData: boolean
  options: ResolvedChannelPostExportOptions
  postIds: readonly string[]
  source: ChannelPostExportSource
}): Promise<string> => {
  const { options } = input
  const canonical = JSON.stringify({
    canViewEmailAndPhone: input.canViewEmailAndPhone,
    columns: options.columns,
    containsContactData: input.containsContactData,
    dedupe: options.dedupe,
    headerStyle: options.headerStyle,
    locale: options.locale,
    postIds: Array.from(new Set(input.postIds)).sort(),
    source: input.source,
    tagIds: [...options.tagIds].sort(),
  })
  return toHex(
    await globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(canonical),
    ),
  )
}

/** The header row: the column keys, or `headerRow` (translated by the caller) when it fits the columns. */
export const resolveHeaderRow = (
  columns: readonly ChannelPostExportColumn[],
  headerRow: readonly string[] | undefined,
): string[] => {
  if (headerRow === undefined) {
    return [...columns]
  }
  if (headerRow.length !== columns.length) {
    throw validationException(
      "headerRow",
      "The header row must have one name per column.",
    )
  }
  return [...headerRow]
}

const NON_FILE_NAME_CHARS = /[^A-Za-z0-9_-]/g

/**
 * `post_{externalPostId|multiple}_{kind}_{DDMMYYYYHHmmss}.csv` of an export
 * given options (ASCII only: the post's channel id is digits).
 */
export const exportFileName = (
  posts: readonly { externalPostId: string }[],
  kind: ChannelPostCommentExportKind,
  at: Date,
): string => {
  const pad = (value: number) => String(value).padStart(2, "0")
  const stamp = `${pad(at.getUTCDate())}${pad(at.getUTCMonth() + 1)}${at.getUTCFullYear()}${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}${pad(at.getUTCSeconds())}`
  const post =
    posts.length === 1 ? (posts[0]?.externalPostId ?? "") : "multiple"
  return `post_${post.replace(NON_FILE_NAME_CHARS, "")}_${kind}_${stamp}.csv`
}

/** What the worker writes for one channel export job. */
export type ChannelExportJobPlan = {
  columns: ChannelPostExportColumn[]
  dedupe: ChannelPostExportDedupe
  headerRow: string[]
}

const jobColumnsSchema = z.array(z.enum(channelPostExportColumns)).min(1)
const jobDedupeSchema = z.enum(channelPostExportDedupes)

/**
 * The columns, dedupe and header row of a job. A job queued without options
 * (every export before options existed) writes the kind's default columns and
 * keys. Throws on a payload that does not fit the kind: the job then fails
 * its file instead of writing a wrong one.
 */
export const resolveChannelExportJobPlan = (input: {
  headerRow?: readonly string[]
  kind: ChannelPostCommentExportKind
  options?: { columns: readonly string[]; dedupe: string }
}): ChannelExportJobPlan => {
  const { kind, options } = input
  if (options === undefined) {
    const columns = [...DEFAULT_EXPORT_COLUMNS[kind]]
    return { columns, dedupe: "kindDefault", headerRow: [...columns] }
  }
  const columns = jobColumnsSchema.parse(options.columns)
  const dedupe = jobDedupeSchema.parse(options.dedupe)
  if (
    !(
      DEDUPES_BY_KIND[kind].includes(dedupe) &&
      columns.every((column) => isColumnSupported(column, kind, "channel"))
    )
  ) {
    throw new Error("The export options do not fit the export kind")
  }
  return {
    columns,
    dedupe,
    headerRow: resolveHeaderRow(columns, input.headerRow),
  }
}
