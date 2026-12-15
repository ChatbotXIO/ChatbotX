import {
  CONVERSION_DESTINATIONS_MAX_PAGE,
  type ConversionDestinationClassification,
  type ConversionStatus,
  conversionEventPlatforms,
  conversionPlatforms,
  type OrderEventDedup,
} from "@chatbotx.io/database/partials"
import {
  type ConversionDestinationCursor,
  type ConversionDestinationRow,
  type ConversionDestinationSort,
  compareConversionDestinationPositions,
  conversionDestinationRepository,
  conversionStatRepository,
} from "@chatbotx.io/database/repositories"
import {
  type MetaCapiChannel,
  metaCapiChannelSchema,
} from "@chatbotx.io/utils/meta-capi"
import { subMonths } from "date-fns"
import { z } from "zod"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import { userService } from "../user/service"
import { workspaceService } from "../workspace/service"
import { decodeCursor, encodeCursor, hashFilters } from "./cursor"
import { addDecimal } from "./decimal"
import {
  metaDestinationKey,
  parseGoogleAdsDestinationKey,
} from "./destination-key"
import { resolveDestinations } from "./destination-ref"
import type {
  ConversionDestinationDetails,
  ConversionDestinationItem,
  ConversionDestinationItemWithTestCode,
} from "./destination-schema"
import { ConversionsRequestError } from "./errors"
import { toConversionEventDetail } from "./event-detail"
import {
  type ConversionAggregateRow,
  type ConversionEventStore,
  conversionEventSources,
  type EventAggregateScope,
} from "./event-sources"
import { findConversionEvent, listConversionEvents } from "./events-read"
import { loadGoogleDestination } from "./google-destination"
import { conversionEventOfMetaName } from "./history-row"
import {
  assertWithinRawHistory,
  enumerateLocalDates,
  localDateOf,
  localDayStart,
  shiftLocalDate,
} from "./local-days"
import {
  CONVERSION_DESTINATIONS_DEFAULT_PAGE,
  CONVERSIONS_DEFAULT_RANGE_DAYS,
  CONVERSIONS_MAX_RANGE_MONTHS,
  type ConversionEventDetail,
  type ConversionEventItem,
  type ConversionReadSource,
  destinationKeySchema,
  listConversionEventsInput,
  localDateSchema,
  MAX_RANGE_DAYS,
} from "./schema"
import {
  buildDestinationFactsInput,
  classRankOf,
  conversionClassificationSchema,
  deriveSetupState,
  loadDestinationSetupInputs,
} from "./setup-state"
import { MAX_OVERVIEW_DESTINATIONS } from "./setup-vocabulary"

const classificationCountsSchema = z.record(
  conversionClassificationSchema,
  z.number(),
)

// ------------------------------------------------------------------ cursor

// ---------------------------------------------------------------- overview

export type ConversionStatusCounts = Record<ConversionStatus, number>

const emptyCounts = (): ConversionStatusCounts => ({
  queued: 0,
  processing: 0,
  sent: 0,
  failed: 0,
  skipped: 0,
})

export type ConversionTotals = {
  counts: ConversionStatusCounts
  /** `purchase` events that were sent. */
  purchases: number
  /** `lead` events that were sent. */
  leads: number
  /** Value of the sent events per currency; currencies are never converted into one another. */
  values: { currency: string; value: string }[]
}

function summarize(rows: ConversionAggregateRow[]): ConversionTotals {
  const counts = emptyCounts()
  const values = new Map<string, string>()
  let purchases = 0
  let leads = 0
  for (const row of rows) {
    counts[row.status] += row.count
    if (row.status !== "sent") {
      continue
    }
    purchases += row.event === "purchase" ? row.count : 0
    leads += row.event === "lead" ? row.count : 0
    if (row.currency !== "" && row.valueSum !== "0") {
      values.set(
        row.currency,
        addDecimal(values.get(row.currency) ?? "0", row.valueSum),
      )
    }
  }
  return {
    counts,
    purchases,
    leads,
    values: [...values].map(([currency, value]) => ({ currency, value })),
  }
}

/** Counts per value of one dimension (`event` or `source`); a store that does not report it is left out. */
function breakdown<TKey extends "event" | "source">(
  rows: ConversionAggregateRow[],
  dimension: TKey,
): {
  key: NonNullable<ConversionAggregateRow[TKey]>
  counts: ConversionStatusCounts
}[] {
  const byKey = new Map<
    NonNullable<ConversionAggregateRow[TKey]>,
    ConversionStatusCounts
  >()
  for (const row of rows) {
    const key = row[dimension]
    if (key === null) {
      continue
    }
    const counts = byKey.get(key) ?? emptyCounts()
    counts[row.status] += row.count
    byKey.set(key, counts)
  }
  return [...byKey]
    .map(([key, counts]) => ({ key, counts }))
    .sort(
      (a, b) =>
        total(b.counts) - total(a.counts) ||
        String(a.key).localeCompare(String(b.key)),
    )
}

const total = (counts: ConversionStatusCounts): number =>
  Object.values(counts).reduce((sum, count) => sum + count, 0)

export const getOverviewInput = z.object({
  workspaceId: z.string(),
  /** Workspace-local days, `YYYY-MM-DD`; default the last 30 days ending today. */
  from: localDateSchema.optional(),
  to: localDateSchema.optional(),
  /**
   * Length of the range ending at `to`, counted in the workspace time zone. The
   * browser sends it instead of a `from` built from its own clock, whose day can
   * differ from the workspace's. Ignored when `from` is given.
   */
  rangeDays: z.number().int().min(1).max(MAX_RANGE_DAYS).optional(),
  platform: conversionEventPlatforms.optional(),
  /** Only these destinations; at most `MAX_OVERVIEW_DESTINATIONS`. */
  destinationKeys: z
    .array(destinationKeySchema)
    .max(MAX_OVERVIEW_DESTINATIONS)
    .optional(),
  event: z.string().optional(),
  source: listConversionEventsInput.shape.source,
})
export type GetOverviewInput = z.input<typeof getOverviewInput>

export type ConversionOverview = {
  range: {
    from: string
    to: string
    timezone: string
    previous: { from: string; to: string }
  }
  /** Summed over the parts that answered; `sources[]` says which did not. */
  totals: ConversionTotals
  /** The same measures for the period of equal length before `range` (history and Google only). */
  previousTotals: ConversionTotals
  series: { date: string; counts: ConversionStatusCounts }[]
  byEvent: { event: string; counts: ConversionStatusCounts }[]
  bySource: {
    source: NonNullable<ConversionAggregateRow["source"]>
    counts: ConversionStatusCounts
  }[]
  /** Destinations per classification (mutually exclusive). */
  destinationStatus: Record<ConversionDestinationClassification, number> | null
  /** Destinations that hold a connection, whatever their classification; null when that part failed. */
  connectedDestinations: number | null
  /** Which part answered; a failing part leaves its figures out instead of failing the call. */
  sources: ConversionReadSource[]
}

type DestinationCounts = {
  byClassification: Record<ConversionDestinationClassification, number>
  connected: number
}

type PartResult<T> = { value: T | null; source: ConversionReadSource }

async function readPart<T>(
  part: ConversionReadSource["part"],
  read: () => Promise<T>,
): Promise<PartResult<T>> {
  try {
    return { value: await read(), source: { part, status: "ok" } }
  } catch (err) {
    logger.warn({ err, part }, "Conversions overview part failed")
    return {
      value: null,
      source: {
        part,
        status: "error",
        errorCode: err instanceof ChatbotXException ? err.code : "readFailed",
      },
    }
  }
}

const aggregateStores = async (
  stores: ConversionEventStore[],
  scope: EventAggregateScope,
): Promise<ConversionAggregateRow[]> =>
  (
    await Promise.all(
      stores.map((store) => conversionEventSources[store].aggregate(scope)),
    )
  ).flat()

// ------------------------------------------------------------ destinations

export const listDestinationsInput = z.object({
  workspaceId: z.string(),
  classification: conversionClassificationSchema.optional(),
  platform: conversionPlatforms.optional(),
  channel: metaCapiChannelSchema.optional(),
  hasAdCustomers: z.boolean().optional(),
  connected: z
    .literal(true)
    .optional()
    .describe(
      "When true, only Meta destinations an offline send can use now (connected and supported); Google Ads is left out. Use it to find a valid destinationKey.",
    ),
  search: z.string().trim().min(1).max(100).optional(),
  sort: z.enum(["operational", "adCustomers"]).default("operational"),
  cursor: z.string().optional(),
  limit: z
    .number()
    .int()
    .min(1)
    .max(CONVERSION_DESTINATIONS_MAX_PAGE)
    .default(CONVERSION_DESTINATIONS_DEFAULT_PAGE),
})
export type ListDestinationsInput = z.input<typeof listDestinationsInput>

const destinationCursorSchema = z.object({
  v: z.literal(1),
  sort: z.enum(["operational", "adCustomers"]),
  /** Hash of the filters the cursor was issued for. */
  h: z.string(),
  classRank: z.number().int(),
  adCustomers30d: z.number().int(),
  failures24h: z.number().int(),
  destinationKey: z.string(),
})

export type ConversionDestinationsPage = {
  items: ConversionDestinationItem[]
  nextCursor: string | null
}

const toMetaItem = (
  row: ConversionDestinationRow,
  lifetime: { sent: number; failed: number },
): ConversionDestinationItem => ({
  destinationKey: row.destinationKey,
  platform: "meta",
  channel: row.channel,
  integrationId: row.integrationId,
  inboxId: row.inboxId,
  name: row.name,
  subtitle: row.subtitle,
  setup: deriveSetupState(row),
  adCustomers7d: row.adCustomers7d,
  adCustomers30d: row.adCustomers30d,
  lifetime,
  autoSendRules: { enabled: row.enabledRules, total: row.totalRules },
  lastSentAt: row.lastSentAt,
  details: null,
  google: null,
})

/** Lifetime `sent` / `failed` per destination key, summed from the daily stats in one query. */
async function loadLifetimeCounts(
  workspaceId: string,
  destinationKeys: string[],
): Promise<Map<string, { sent: number; failed: number }>> {
  const rows = await conversionStatRepository.sumByDestination({
    workspaceId,
    destinationKeys,
  })
  const byKey = new Map<string, { sent: number; failed: number }>()
  for (const { destinationKey, status, count } of rows) {
    const lifetime = byKey.get(destinationKey) ?? { sent: 0, failed: 0 }
    if (status === "sent" || status === "failed") {
      lifetime[status] += count
    }
    byKey.set(destinationKey, lifetime)
  }
  return byKey
}

/** The settings facts of one destination, from the stored columns only (no Meta call). */
const toDetails = (
  row: ConversionDestinationRow,
  editorName: string | null,
  includeTestEventCode: boolean,
): ConversionDestinationDetails & { testEventCode?: string | null } => {
  let lastEditor: ConversionDestinationDetails["lastEditor"] = null
  if (editorName) {
    lastEditor = { kind: "member", name: editorName }
  } else if (row.capiSettingsUpdatedAt && !row.capiSettingsUpdatedById) {
    lastEditor = { kind: "api" }
  }
  let connectionMethod: ConversionDestinationDetails["connectionMethod"] = null
  if (row.connection !== "notConnected") {
    connectionMethod =
      row.capiConnectionMethod ??
      (row.hasCapiAccessToken ? "dedicatedToken" : "channelLogin")
  }
  return {
    datasetId: row.datasetId,
    connectionMethod,
    settingsUpdatedAt: row.capiSettingsUpdatedAt,
    lastEditor,
    testModeOn: (row.capiTestEventCode ?? "") !== "",
    // The Page-wide test code is a credential-like routing value: only a caller
    // allowed to edit it receives it; everyone else (and every public token) gets
    // `testModeOn` alone.
    ...(includeTestEventCode
      ? { testEventCode: row.capiTestEventCode || null }
      : {}),
  }
}

/**
 * Where an entry sorts. A Meta row carries the `classRank` the inventory query
 * ordered it by (the cursor must match that order exactly); Google's one row
 * has no such row, so its rank comes from the same table in code.
 */
const positionOf = (entry: {
  item: ConversionDestinationItem
  row: ConversionDestinationRow | null
}): ConversionDestinationCursor => ({
  classRank:
    entry.row?.classRank ??
    classRankOf(entry.item.setup.classification, entry.item.adCustomers30d),
  adCustomers30d: entry.item.adCustomers30d,
  failures24h: entry.row?.failures24h ?? 0,
  destinationKey: entry.item.destinationKey,
})

class ConversionsService {
  /** One page of events of every platform, newest first (see `listConversionEvents`). */
  readonly listEvents = listConversionEvents

  /**
   * One live destination by key, with the same item a list page returns. A key
   * that names no live destination of the workspace (including the
   * `meta:{channel}:integration:{id}` form of a destination whose inbox is
   * gone) is `destinationNotFound`.
   */
  async getDestination(input: {
    workspaceId: string
    destinationKey: string
    /** Return the Page-wide test code in `details`; only for a caller who may edit it. */
    includeTestEventCode?: boolean
  }): Promise<ConversionDestinationItemWithTestCode> {
    const { workspaceId, destinationKey, includeTestEventCode = false } = input
    if (parseGoogleAdsDestinationKey(destinationKey)) {
      const google = await loadGoogleDestination(workspaceId)
      if (google?.destinationKey !== destinationKey) {
        throw new ConversionsRequestError("destinationNotFound")
      }
      return google
    }
    const [row] = await loadDestinationSetupInputs({
      workspaceId,
      destinationKeys: [destinationKey],
    })
    if (!row) {
      throw new ConversionsRequestError("destinationNotFound")
    }
    const [lifetime, editor] = await Promise.all([
      loadLifetimeCounts(workspaceId, [row.destinationKey]),
      row.capiSettingsUpdatedById
        ? userService.findById(row.capiSettingsUpdatedById)
        : undefined,
    ])
    return {
      ...toMetaItem(
        row,
        lifetime.get(row.destinationKey) ?? {
          sent: 0,
          failed: 0,
        },
      ),
      details: toDetails(row, editor?.name ?? null, includeTestEventCode),
    }
  }

  /**
   * The destination of one channel integration, for a screen that starts from
   * the integration (its Ads tab). Null when the integration has no destination
   * (for example a deleted inbox); any other failure is rethrown.
   */
  async getIntegrationDestination(input: {
    workspaceId: string
    channel: MetaCapiChannel
    inboxId: string
    integrationId: string
  }): Promise<ConversionDestinationItem | null> {
    try {
      return await this.getDestination({
        workspaceId: input.workspaceId,
        destinationKey: metaDestinationKey(input),
      })
    } catch (error) {
      if (
        error instanceof ConversionsRequestError &&
        error.key === "destinationNotFound"
      ) {
        return null
      }
      throw error
    }
  }

  /** One event by its public id, as a list returns it. */
  async getEvent(input: {
    workspaceId: string
    id: string
  }): Promise<ConversionEventItem> {
    return (await findConversionEvent(input)).item
  }

  /** One event by its public id with what only its own page needs: order lines, error text, copies, and which actions are open. */
  async getEventDetail(input: {
    workspaceId: string
    id: string
  }): Promise<ConversionEventDetail> {
    const { item, record } = await findConversionEvent(input)
    return await toConversionEventDetail(input.workspaceId, item, record)
  }

  /** The Conversions settings as `conversionSettings.get/update`, the pages and the actions return them: the workspace row narrowed to what is public. */
  async getSettings(workspaceId: string) {
    const { orderEventDedup } = await workspaceService.findById({
      id: workspaceId,
    })
    return { orderEventDedup }
  }

  async updateSettings(
    workspaceId: string,
    data: { orderEventDedup?: OrderEventDedup },
  ) {
    const { orderEventDedup } = await workspaceService.updateSettings({
      id: workspaceId,
      data,
    })
    return { orderEventDedup }
  }

  /**
   * Everything Overview shows in one call. The history (daily stats plus
   * today's live count), the in-flight rows, Google's stats service and the
   * destination counts are read in parallel; each part that fails is left out
   * and reported in `sources[]`.
   */
  async getOverview(rawInput: GetOverviewInput): Promise<ConversionOverview> {
    const input = getOverviewInput.parse(rawInput)
    const workspace = await workspaceService.find({
      where: { id: input.workspaceId },
    })
    const timezone = workspace?.timezone ?? "UTC"
    const now = new Date()
    const todayLocal = localDateOf(now, timezone)
    const to = input.to ?? todayLocal
    const from =
      input.from ??
      shiftLocalDate(
        to,
        -((input.rangeDays ?? CONVERSIONS_DEFAULT_RANGE_DAYS) - 1),
      )
    if (from > to) {
      throw new ConversionsRequestError("invalidRange")
    }
    assertWithinRawHistory(localDayStart(from, timezone), now, timezone)
    if (
      localDayStart(from, timezone).getTime() <
      subMonths(
        localDayStart(to, timezone),
        CONVERSIONS_MAX_RANGE_MONTHS,
      ).getTime()
    ) {
      throw new ConversionsRequestError("invalidRange")
    }
    const days = enumerateLocalDates(from, to)
    const previousTo = shiftLocalDate(from, -1)
    const previousFrom = shiftLocalDate(previousTo, -(days.length - 1))

    const scoped = input.destinationKeys?.length
      ? await resolveDestinations({
          workspaceId: input.workspaceId,
          destinationKeys: [...new Set(input.destinationKeys)],
        })
      : undefined
    const base = {
      workspaceId: input.workspaceId,
      platform: input.platform,
      destinations: scoped,
      event: input.event ? conversionEventOfMetaName(input.event) : undefined,
      source: input.source,
      timezone,
      todayLocal,
    }
    const current: EventAggregateScope = { ...base, from, to }
    const previous: EventAggregateScope = {
      ...base,
      from: previousFrom,
      to: previousTo,
    }

    const [history, inFlight, googleAds, tiktok, destinations] =
      await Promise.all([
        readPart("history", async () => {
          const [currentRows, previousRows] = await Promise.all([
            aggregateStores(["history"], current),
            aggregateStores(["history"], previous),
          ])
          return { current: currentRows, previous: previousRows }
        }),
        readPart("inFlight", () => aggregateStores(["inFlight"], current)),
        readPart("googleAds", async () => {
          const [currentRows, previousRows] = await Promise.all([
            aggregateStores(["googleAds"], current),
            aggregateStores(["googleAds"], previous),
          ])
          return { current: currentRows, previous: previousRows }
        }),
        readPart("tiktok", async () => {
          const [currentRows, previousRows] = await Promise.all([
            aggregateStores(["tiktok"], current),
            aggregateStores(["tiktok"], previous),
          ])
          return { current: currentRows, previous: previousRows }
        }),
        readPart("destinations", () =>
          this.countDestinationsByClassification(input.workspaceId, now),
        ),
      ])

    const currentRows = [
      ...(history.value?.current ?? []),
      ...(inFlight.value ?? []),
      ...(googleAds.value?.current ?? []),
      ...(tiktok.value?.current ?? []),
    ]
    const previousRows = [
      ...(history.value?.previous ?? []),
      ...(googleAds.value?.previous ?? []),
      ...(tiktok.value?.previous ?? []),
    ]
    const byDay = new Map(days.map((date) => [date, emptyCounts()]))
    for (const row of currentRows) {
      const counts = row.localDate ? byDay.get(row.localDate) : undefined
      if (counts) {
        counts[row.status] += row.count
      }
    }

    return {
      range: {
        from,
        to,
        timezone,
        previous: { from: previousFrom, to: previousTo },
      },
      totals: summarize(currentRows),
      previousTotals: summarize(previousRows),
      series: days.map((date) => ({
        date,
        counts: byDay.get(date) ?? emptyCounts(),
      })),
      byEvent: breakdown(currentRows, "event").map(({ key, counts }) => ({
        event: key,
        counts,
      })),
      bySource: breakdown(currentRows, "source").map(({ key, counts }) => ({
        source: key,
        counts,
      })),
      destinationStatus: destinations.value?.byClassification ?? null,
      connectedDestinations: destinations.value?.connected ?? null,
      sources: [
        history.source,
        inFlight.source,
        googleAds.source,
        tiktok.source,
        destinations.source,
      ],
    }
  }

  /** How many Meta destinations (datasets on a channel) hold a connection. */
  async countConnectedMetaDestinations(
    workspaceId: string,
    now = new Date(),
  ): Promise<number> {
    const rows = await conversionDestinationRepository.countByClassification(
      await buildDestinationFactsInput(workspaceId, now),
    )
    return rows.reduce((sum, row) => sum + row.connected, 0)
  }

  /**
   * Destinations per classification, mutually exclusive: the status strip and the
   * filter chip counts, plus how many hold a connection (Google Ads, when it is
   * set up at all, is connected).
   */
  async countDestinationsByClassification(
    workspaceId: string,
    now = new Date(),
  ): Promise<DestinationCounts> {
    const [rows, google] = await Promise.all([
      buildDestinationFactsInput(workspaceId, now).then((factsInput) =>
        conversionDestinationRepository.countByClassification(factsInput),
      ),
      loadGoogleDestination(workspaceId),
    ])
    const counts = classificationCountsSchema.parse(
      Object.fromEntries(
        conversionClassificationSchema.options.map((value) => [value, 0]),
      ),
    )
    let connected = 0
    for (const row of rows) {
      counts[row.classification] += row.count
      connected += row.connected
    }
    if (google) {
      counts[google.setup.classification] += 1
      connected += 1
    }
    return { byClassification: counts, connected }
  }

  /**
   * One page of destinations in a fixed query plan, whatever the page holds:
   * one inventory query (ad customers, event facts, classification and rank all
   * joined in before ordering and paging), one lifetime-stats query for the
   * page, plus the credential and Google reads. Google Ads (at most one
   * destination) is merged in by the same sort position, so it lands on the
   * page where it belongs and paging stays exact.
   */
  async listDestinations(
    rawInput: ListDestinationsInput,
  ): Promise<ConversionDestinationsPage> {
    const input = listDestinationsInput.parse(rawInput)
    const now = new Date()
    const hash = await hashFilters([
      input.workspaceId,
      input.sort,
      input.classification,
      input.platform,
      input.channel,
      input.hasAdCustomers,
      input.connected,
      input.search,
    ])
    const after = input.cursor
      ? this.decodeDestinationCursor(input.cursor, input.sort, hash)
      : undefined

    const includesMeta = input.platform !== "google"
    const includesGoogle =
      input.platform !== "meta" &&
      input.channel === undefined &&
      input.connected !== true
    const [metaRows, google] = await Promise.all([
      includesMeta ? this.readInventory(input, now, after) : [],
      includesGoogle ? loadGoogleDestination(input.workspaceId) : null,
    ])

    const googleItem =
      google && this.matchesGoogle(google, input, after) ? google : null
    type Entry = {
      item: ConversionDestinationItem
      row: ConversionDestinationRow | null
    }
    const entries: Entry[] = [
      ...metaRows.map((row) => ({
        row,
        item: toMetaItem(row, { sent: 0, failed: 0 }),
      })),
      ...(googleItem ? [{ row: null, item: googleItem }] : []),
    ]
    entries.sort((a, b) =>
      compareConversionDestinationPositions(
        input.sort,
        positionOf(a),
        positionOf(b),
      ),
    )
    const page = entries.slice(0, input.limit)
    const last = page.at(-1)

    const lifetimeByKey = await loadLifetimeCounts(
      input.workspaceId,
      page.flatMap(({ row, item }) => (row ? [item.destinationKey] : [])),
    )

    return {
      items: page.map(({ item, row }) =>
        row
          ? {
              ...item,
              lifetime: lifetimeByKey.get(item.destinationKey) ?? {
                sent: 0,
                failed: 0,
              },
            }
          : item,
      ),
      nextCursor:
        entries.length > input.limit && last
          ? encodeCursor({
              v: 1,
              sort: input.sort,
              h: hash,
              ...positionOf(last),
            })
          : null,
    }
  }

  private async readInventory(
    input: z.output<typeof listDestinationsInput>,
    now: Date,
    after: ConversionDestinationCursor | undefined,
  ): Promise<ConversionDestinationRow[]> {
    return await conversionDestinationRepository.listInventory({
      ...(await buildDestinationFactsInput(input.workspaceId, now)),
      classification: input.classification,
      channel: input.channel,
      hasAdCustomers: input.hasAdCustomers,
      connected: input.connected,
      search: input.search,
      sort: input.sort,
      after,
      // One extra row tells whether another page follows.
      limit: input.limit + 1,
    })
  }

  /** Whether Google's one row passes the filters and sorts after the cursor. */
  private matchesGoogle(
    item: ConversionDestinationItem,
    input: z.output<typeof listDestinationsInput>,
    after: ConversionDestinationCursor | undefined,
  ): boolean {
    const passesFilters =
      (!input.classification ||
        item.setup.classification === input.classification) &&
      input.hasAdCustomers !== true &&
      (!input.search ||
        item.name.toLowerCase().includes(input.search.toLowerCase()))
    return (
      passesFilters &&
      (!after ||
        compareConversionDestinationPositions(
          input.sort,
          positionOf({ item, row: null }),
          after,
        ) > 0)
    )
  }

  private decodeDestinationCursor(
    raw: string,
    sort: ConversionDestinationSort,
    hash: string,
  ): ConversionDestinationCursor {
    const cursor = decodeCursor(raw, destinationCursorSchema)
    if (cursor.sort !== sort || cursor.h !== hash) {
      throw new ConversionsRequestError("cursorFilterMismatch")
    }
    const { classRank, adCustomers30d, failures24h, destinationKey } = cursor
    return { classRank, adCustomers30d, failures24h, destinationKey }
  }
}

export const conversionsService = new ConversionsService()
