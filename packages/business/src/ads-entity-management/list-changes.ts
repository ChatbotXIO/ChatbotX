import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import { adsLevels } from "../ads-analytics/ad-performance-report-schema"
import { ChatbotXException } from "../errors"
import {
  type ListChangesInput,
  type ListChangesOutput,
  listChangesInputSchema,
} from "./schema"

const DIGITS_ONLY = /^\d+$/
/** The largest id PostgreSQL's bigint holds: a larger cursor is ours to refuse, not the database's to fail on. */
const MAX_BIGINT = 9_223_372_036_854_775_807n

/** The cursor is the id of the last row of the page (ids are time-ordered), wrapped so a caller does not build one. */
const encodeCursor = (id: string): string =>
  btoa(JSON.stringify({ id })).replaceAll("+", "-").replaceAll("/", "_")

function decodeCursor(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(
      atob(raw.replaceAll("-", "+").replaceAll("_", "/")),
    )
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "id" in parsed &&
      typeof parsed.id === "string" &&
      DIGITS_ONLY.test(parsed.id) &&
      BigInt(parsed.id) <= MAX_BIGINT
    ) {
      return parsed.id
    }
  } catch {
    // falls through to the refusal below
  }
  throw new ChatbotXException("The cursor is not valid", "invalidCursor", 422)
}

/**
 * `ads.listChanges`: our own history of changes, newest first, from
 * `AdsChange` (never a call to a network). Filters by network, level, object,
 * ad account, state and time; paged by a keyset cursor, so a change made while
 * paging never repeats or skips a row.
 */
export async function listAdsChanges(
  raw: ListChangesInput & { workspaceId: string },
): Promise<ListChangesOutput> {
  const { workspaceId, ...rest } = raw
  const input = listChangesInputSchema.parse(rest)
  const afterId = input.cursor ? decodeCursor(input.cursor) : undefined
  const rows = await adsChangeRepository.listChanges({
    workspaceId,
    limit: input.limit + 1,
    ...(input.network === undefined ? {} : { network: input.network }),
    ...(input.level === undefined ? {} : { level: input.level }),
    ...(input.objectId === undefined ? {} : { objectKey: input.objectId }),
    ...(input.adAccountId === undefined
      ? {}
      : { adAccountKey: input.adAccountId }),
    ...(input.state === undefined ? {} : { state: input.state }),
    ...(input.from === undefined ? {} : { from: new Date(input.from) }),
    ...(input.to === undefined ? {} : { to: new Date(input.to) }),
    ...(afterId === undefined ? {} : { after: { id: afterId } }),
  })
  const page = rows.slice(0, input.limit)
  const last = page.at(-1)
  return {
    changes: page.map((row) => ({
      id: row.id,
      requestId: row.requestId,
      createdAt: row.createdAt.toISOString(),
      actor: { kind: row.actorKind, id: row.actorId },
      network: row.network,
      adAccountId: row.adAccountKey,
      level: adsLevels.parse(row.level),
      objectId: row.objectKey,
      field: row.field,
      expected: row.expected,
      target: row.target,
      observed: row.observed,
      state: row.state,
      code: row.code,
      effectiveAt: row.effectiveAt?.toISOString() ?? null,
      vendorTaskId: row.vendorTaskId,
    })),
    nextCursor:
      rows.length > input.limit && last ? encodeCursor(last.id) : null,
  }
}
