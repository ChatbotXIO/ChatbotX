import {
  ADS_ATTENTION_ACCOUNT_SUBJECT,
  adsAttentionKinds,
  isPositiveBigint,
} from "@chatbotx.io/database/partials"
import {
  type AdsAttentionListCursor,
  type AdsAttentionListRow,
  type AdsAttentionVisibility,
  adsAttentionReadRepository,
} from "@chatbotx.io/database/repositories"
import { isValidPostgresTimestampWithOffset } from "@chatbotx.io/utils/postgres-timestamp"
import { z } from "zod"
import { adsAttentionException } from "./errors"
import {
  type AttentionItem,
  attentionSubjectLevels,
  type ListAttentionInput,
  type ListAttentionOutput,
  listAttentionInputSchema,
} from "./schema"

/**
 * Who sees what (plan §5 PR 2 storm control, phase C open question 4):
 *
 * - an `active` account shows every kind;
 * - an `accessLost` account shows only `reconnect`: reconnecting is the fix,
 *   and its other items describe a state we no longer read;
 * - `notSelected` (the workspace left the account out) and `deleted` accounts
 *   show nothing; a missing or tombstoned account row shows nothing either
 *   (deletion drains its items);
 * - an open account-level `accountUnavailable` or `reconnect` hides every
 *   campaign, ad set and ad item of the same account: the account is the one
 *   thing to fix, its children follow from it. The hidden items stay stored
 *   and come back when the account item resolves.
 */
const VISIBILITY: AdsAttentionVisibility = {
  kindsByLifecycle: {
    active: adsAttentionKinds.options,
    accessLost: ["reconnect"],
  },
  suppressingKinds: ["accountUnavailable", "reconnect"],
}

/** `openedAt` as the repository writes it: UTC text to the microsecond. */
const CURSOR_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/

/** Versioned: an older cursor shape is rejected, never misread. Both values reach SQL as `::timestamptz` and `::bigint`, so only valid ones pass. */
const listCursorSchema = z.object({
  v: z.literal(1),
  openedAt: z
    .string()
    .regex(CURSOR_TIMESTAMP)
    .refine(isValidPostgresTimestampWithOffset),
  id: z.string().refine(isPositiveBigint),
})

const encodeListCursor = (row: AdsAttentionListRow): string =>
  Buffer.from(
    JSON.stringify({ v: 1, openedAt: row.openedAtCursor, id: row.id }),
  ).toString("base64url")

function decodeListCursor(raw: string): AdsAttentionListCursor {
  try {
    const { openedAt, id } = listCursorSchema.parse(
      JSON.parse(Buffer.from(raw, "base64url").toString("utf8")),
    )
    return { openedAt, id }
  } catch {
    throw adsAttentionException("invalidCursor")
  }
}

function toSubject(row: AdsAttentionListRow): AttentionItem["subject"] {
  if (row.subjectKey === ADS_ATTENTION_ACCOUNT_SUBJECT) {
    return { level: "account", key: row.adAccountKey, name: row.accountName }
  }
  const separator = row.subjectKey.indexOf(":")
  const level = attentionSubjectLevels.safeParse(
    row.subjectKey.slice(0, separator),
  )
  return {
    // Writers only store `campaign:`, `adSet:` and `ad:` subjects.
    level: level.success ? level.data : "ad",
    key: row.subjectKey.slice(separator + 1),
    name: row.objectName,
  }
}

const toAttentionItem = (row: AdsAttentionListRow): AttentionItem => ({
  id: row.id,
  kind: row.kind,
  network: row.network,
  adAccountId: row.adAccountKey,
  adAccountName: row.accountName,
  subject: toSubject(row),
  reasonCode: row.reasonCode,
  openedAt: row.openedAt,
  episodeId: row.episodeId,
  // No network documents a deep link for these fixes yet (docs/ads.md "Not checked").
  fixUrl: null,
})

/** The open attention items of a workspace the caller sees, newest first, one keyset page. */
export async function listAttention(
  input: ListAttentionInput & { workspaceId: string },
): Promise<ListAttentionOutput> {
  const { workspaceId, ...rest } = input
  const filters = listAttentionInputSchema.parse(rest)
  const rows = await adsAttentionReadRepository.listVisibleOpenItems({
    workspaceId,
    network: filters.network,
    adAccountKey: filters.adAccountId,
    kind: filters.kind,
    visibility: VISIBILITY,
    cursor: filters.cursor ? decodeListCursor(filters.cursor) : undefined,
    limit: filters.limit + 1,
  })
  const page = rows.slice(0, filters.limit)
  const last = page.at(-1)
  return {
    data: page.map(toAttentionItem),
    nextCursor:
      rows.length > filters.limit && last ? encodeListCursor(last) : null,
  }
}
