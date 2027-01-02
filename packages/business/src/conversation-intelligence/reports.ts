import { stripReferenceMarkers } from "@chatbotx.io/database/partials"
import {
  type FindingOrder,
  type FindingPosition,
  intelligenceReportRepository as repository,
} from "@chatbotx.io/database/repositories"
import { withCache } from "@chatbotx.io/redis"
import { subYears } from "date-fns"
import { formatInTimeZone, fromZonedTime } from "date-fns-tz"
import {
  type ConversationMemberScope,
  conversationMemberScope,
} from "../conversation/member-scope"
import { percentChange } from "../percent-change"
import { workspaceService } from "../workspace/service"
import { intelligenceReportCacheTag } from "./policy"
import { calculateIntelligenceReports } from "./report-calculation"
import type {
  IntelligenceReportCard,
  IntelligenceReportId,
} from "./report-catalog"
import {
  conversationIntelligenceService as intelligence,
  intelligenceException,
} from "./service"

/** Reports reach back two years, counted from today in the workspace timezone. */
export function earliestReportFrom(timezone: string, now = new Date()) {
  const today = formatInTimeZone(now, timezone, "yyyy-MM-dd")
  // subYears keeps 29 February valid (28 February two years earlier).
  const start = subYears(new Date(`${today}T00:00:00Z`), 2)
  return fromZonedTime(`${start.toISOString().slice(0, 10)}T00:00:00`, timezone)
}

export type IntelligenceReportInput = {
  workspaceId: string
  from: Date
  to: Date
  inboxIds?: string[]
  channels?: string[]
  scope?: ConversationMemberScope
}
export type IntelligenceFindingsInput = IntelligenceReportInput & {
  cursor?: string
  limit?: number
  sort?: FindingOrder
  ascending?: boolean
}

const REPORT_CACHE_TTL_SECONDS = 120

function scopeCacheKey(scope: ConversationMemberScope | undefined) {
  if (!scope || scope.chatScope === "all") {
    return "all"
  }
  if (scope.chatScope === "none") {
    return "none"
  }
  return `assigned:${scope.userId}:${[...scope.teamIds].sort().join(",")}`
}

/** Same shape as the analytics dashboards' `analyticsTimeRangeCacheKey`. */
function reportCacheKey(
  input: IntelligenceReportInput,
  timezone: string,
  previousFrom: Date,
) {
  const list = (values?: string[]) => [...(values ?? [])].sort().join(",")
  return [
    intelligenceReportCacheTag(input.workspaceId),
    "v2",
    timezone,
    previousFrom.toISOString(),
    input.from.toISOString(),
    input.to.toISOString(),
    list(input.inboxIds),
    list(input.channels),
    scopeCacheKey(input.scope),
  ].join(":")
}

async function reportWindow(input: IntelligenceReportInput) {
  const duration = input.to.getTime() - input.from.getTime()
  if (!(duration > 0 && duration <= 91 * 86_400_000)) {
    throw intelligenceException("invalidRange")
  }
  const workspace = await workspaceService.findForAuth({
    id: input.workspaceId,
  })
  if (!workspace) {
    throw intelligenceException("forbidden", 403)
  }
  const timezone = workspace.timezone
  const wallTime = (value: Date) =>
    new Date(
      formatInTimeZone(value, timezone, "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'"),
    ).getTime()
  const calendarDuration = wallTime(input.to) - wallTime(input.from)
  if (!(calendarDuration > 0 && calendarDuration <= 90 * 86_400_000)) {
    throw intelligenceException("invalidRange")
  }
  if (input.from < earliestReportFrom(timezone)) {
    throw intelligenceException("invalidRange")
  }
  const previousFrom = fromZonedTime(
    new Date(wallTime(input.from) - calendarDuration)
      .toISOString()
      .slice(0, -1),
    timezone,
  )
  const { workspaceId, from, to, channels, inboxIds } = input
  return {
    key: reportCacheKey(input, timezone, previousFrom),
    query: {
      workspaceId,
      from,
      to,
      channels,
      inboxIds,
      previousFrom,
      timezone,
      scope: conversationMemberScope.sqlWhere(input.scope),
    },
    cache: {
      ttl: REPORT_CACHE_TTL_SECONDS,
      tags: [intelligenceReportCacheTag(workspaceId)],
    },
  }
}

type Window = Awaited<ReturnType<typeof reportWindow>>
function summary({ key, query: input, cache }: Window) {
  return withCache(
    `summary:${key}`,
    async () => {
      const { timezone, previousFrom } = input
      const now = new Date()
      const metrics = await repository.aggregate(input, now)
      const cards = calculateIntelligenceReports(metrics, true)
      const previous = calculateIntelligenceReports(metrics, false)
      return {
        from: input.from,
        to: input.to,
        previousFrom,
        timezone,
        updatedAt: now,
        cards: cards.map((card) => {
          const prior =
            card.basis === "current"
              ? null
              : (previous.find((item) => item.id === card.id)?.value ?? null)
          return { ...card, previous: prior, change: reportChange(card, prior) }
        }),
      }
    },
    cache,
  )
}

const CURSOR = /^(\d{1,16}):(\d{1,19}):(\d{1,2})$/
async function findingPage(window: Window, input: IntelligenceFindingsInput) {
  const { query, key, cache } = window
  const { limit = 50, sort = "latest", ascending = false, cursor } = input
  const parsed = cursor ? CURSOR.exec(cursor) : null
  if (
    cursor &&
    (!parsed ||
      Number(parsed[1]) > Date.now() ||
      BigInt(parsed[2] ?? 0) > 9223372036854775807n)
  ) {
    throw intelligenceException("invalidRange")
  }
  const after = parsed
    ? { id: String(parsed[2]), ordinal: Number(parsed[3]) }
    : undefined
  const now = parsed ? new Date(Number(parsed[1])) : new Date()
  const load = async () => {
    const positions = await repository.findings(query, now, {
      limit,
      sort,
      ascending,
      after,
    })
    if (after && sort !== "latest") {
      const anchor = positions.shift()
      if (anchor?.id !== after.id || anchor.ordinal !== after.ordinal) {
        throw intelligenceException("conflict", 409)
      }
    }
    const last = positions[limit - 1]
    const nextCursor =
      positions.length > limit && last
        ? `${now.getTime()}:${last.id}:${last.ordinal}`
        : null
    return { positions: positions.slice(0, limit), nextCursor }
  }
  const page = await withCache(
    `findings:${sort}:${ascending}:${limit}:${cursor ?? "first"}:${key}`,
    load,
    cache,
  )
  return {
    rows: await validatedRows(query, page.positions),
    nextCursor: page.nextCursor,
  }
}

async function validatedRows(
  query: Window["query"],
  positions: FindingPosition[],
) {
  if (!positions.length) {
    return []
  }
  const ids = [...new Set(positions.map((row) => row.id))]
  const analyses = await repository.analysisSources(query, ids)
  const batch = await intelligence.sourceBatch(
    query.workspaceId,
    analyses.flatMap((row) => row.sources),
  )
  const readable = new Map<string, (typeof analyses)[number]>()
  for (const row of analyses) {
    if (
      row.sources.length &&
      (await intelligence.readSources(row, row.sources, batch))
    ) {
      readable.set(row.id, row)
    }
  }
  return positions.flatMap(({ id, ordinal }) => {
    const row = readable.get(id)
    const finding = row?.findings?.[ordinal - 1]
    if (!(row && finding) || finding.status === "CLOSED") {
      return []
    }
    return [
      {
        rowId: `${id}:${ordinal}`,
        conversationId: row.conversationId,
        contactId: row.contactId,
        ...(row.contactName ? { contactName: row.contactName } : {}),
        findingTitle: stripReferenceMarkers(finding.title),
        findingCode: finding.code,
        label: stripReferenceMarkers(finding.reason),
        value: 1,
        series: stripReferenceMarkers(finding.suggestedAction),
      },
    ]
  })
}

// Fetch compact positions in larger windows so CSV and complete reports
// avoid recomputing the conversation history for every 50 evidence reads.
async function* findingBatches({ query }: Window, snapshot: Date) {
  const limit = 1000
  let after: FindingPosition | undefined
  do {
    const positions = await repository.findings(query, snapshot, {
      limit,
      after,
      sort: "latest",
      ascending: false,
    })
    const page = positions.slice(0, limit)
    for (let offset = 0; offset < page.length; offset += 50) {
      const rows = await validatedRows(query, page.slice(offset, offset + 50))
      yield rows.map(({ rowId: _rowId, ...row }) => row)
    }
    after = positions.length > limit ? page.at(-1) : undefined
  } while (after)
}

export const intelligenceReports = {
  async findings(input: IntelligenceFindingsInput) {
    return findingPage(await reportWindow(input), input)
  },
  async get(input: IntelligenceReportInput & { summaryOnly?: boolean }) {
    const window = await reportWindow(input)
    const report = await summary(window)
    if (input.summaryOnly) {
      return report
    }
    const rows: IntelligenceReportCard["rows"] = []
    for await (const batch of findingBatches(window, report.updatedAt)) {
      rows.push(...batch)
    }
    return {
      ...report,
      cards: report.cards.map((card) =>
        card.id === "B4"
          ? {
              ...card,
              rows,
              value: rows.length,
              change: reportChange(
                { ...card, value: rows.length },
                card.previous,
              ),
            }
          : card,
      ),
    }
  },
  /** CSV of every card, or only cardIds (the card menu's Export CSV). */
  async export(
    input: IntelligenceReportInput & { cardIds?: IntelligenceReportId[] },
  ) {
    const window = await reportWindow(input)
    const report = await summary(window)
    const only = input.cardIds?.length ? new Set(input.cardIds) : null
    const lines: string[] = [
      [
        "metric",
        "basis",
        "unit",
        "value",
        "label",
        "series",
        "from",
        "to",
        "timezone",
        "previous",
        "change",
        "changeKind",
        "contactId",
        "conversationId",
        "findingCode",
        "findingTitle",
      ]
        .map(csvCell)
        .join(","),
    ]
    for (const card of report.cards) {
      if (only && !only.has(card.id)) {
        continue
      }
      const append = (row: IntelligenceReportCard["rows"][number]) => {
        lines.push(
          [
            card.id,
            card.basis,
            card.unit,
            row.value === null ? "" : String(row.value),
            row.label,
            row.series ?? "",
            report.from.toISOString(),
            report.to.toISOString(),
            report.timezone,
            String(card.previous ?? ""),
            card.change.value ?? "",
            card.change.kind,
            row.contactId ?? "",
            row.conversationId ?? "",
            row.findingCode ?? "",
            row.findingTitle ?? "",
          ]
            .map(csvCell)
            .join(","),
        )
      }
      let written = 0
      if (card.id === "B4") {
        for await (const batch of findingBatches(window, report.updatedAt)) {
          for (const row of batch) {
            append(row)
          }
          written += batch.length
        }
      } else {
        for (const row of card.rows) {
          append(row)
        }
        written = card.rows.length
      }
      if (!written) {
        append({
          label: "",
          value: card.id === "B4" ? 0 : card.value,
          series: null,
        })
      }
    }
    const day = (value: Date) =>
      formatInTimeZone(value, report.timezone, "yyyy-MM-dd")
    // The end is exclusive: the file names the last included day.
    const range = `${day(report.from)}-${day(new Date(report.to.getTime() - 1))}`
    const cards = only && only.size === 1 ? `-${[...only][0]}` : ""
    return {
      filename: `conversation-intelligence${cards}-${range}.csv`,
      contentType: "text/csv;charset=utf-8",
      content: lines.join("\r\n"),
    }
  },
}
export type IntelligenceReportChange = {
  /** percent: relative change; points: rate difference in pp; new: up from 0. */
  kind: "percent" | "points" | "new" | "unavailable"
  value: number | null
}
/** How a card compares with the previous period. */
export function reportChange(
  card: { unit: string; value: number | null },
  prior: number | null,
): IntelligenceReportChange {
  const { value } = card
  if (prior === null || value === null) {
    return { kind: "unavailable", value: null }
  }
  if (card.unit === "percent") {
    return { kind: "points", value: Math.round((value - prior) * 10) / 10 }
  }
  if (prior === 0) {
    return value > 0
      ? { kind: "new", value: null }
      : { kind: "percent", value: 0 }
  }
  return { kind: "percent", value: percentChange(value, prior) }
}
const CSV_FORMULA = /^[\s]*[=+@\-\t\r]/u
export function csvCell(value: string | number) {
  if (typeof value === "number") {
    return `"${value}"`
  }
  const safe = CSV_FORMULA.test(value) ? `'${value}` : value
  return `"${safe.replaceAll('"', '""')}"`
}
