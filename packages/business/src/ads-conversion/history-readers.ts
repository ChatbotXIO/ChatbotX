import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  type AdsConversionCapiStatusCount,
  type AdsConversionEventCountByAd,
  type AdsConversionEventCountByDayAndAd,
  adsConversionEventRepository,
  type ConversionAdsExportRow,
  conversionEventRepository,
} from "@chatbotx.io/database/repositories"
import {
  type AdsConversionCapiStatus,
  type AdsConversionChannel,
  adsConversionCapiStatusValues,
  adsConversionChannelSchema,
  adsConversionEventTypeValues,
} from "@chatbotx.io/database/schema"
import { DEFAULT_ADS_CONVERSION_CHANNEL } from "@chatbotx.io/utils/channel"
import {
  type MetaCapiChannel,
  metaCapiChannelSchema,
} from "@chatbotx.io/utils/meta-capi"
import { metaDestinationKey } from "../conversions/destination-key"
import { ConversionsRequestError } from "../conversions/errors"
import { isHistoryReady } from "../conversions/history-readiness"
import { adsConversionEventPublicId } from "../conversions/history-row"
import { assertWithinRawHistory } from "../conversions/local-days"
import { verifyReaderParity } from "./reader-parity"
import type { getCtwaFunnelInput } from "./schema"

/**
 * The Auto send readers over the Conversions history (`ConversionEvent`, raw
 * rows kept 13 months), in the row shapes the funnel and delivery summary were
 * built from, so the service that aggregates them did not change. The
 * working-table reads (`adsConversionEventRepository.count…`) stay only for the rollout comparison
 * (`reader-parity.ts`); they go once production parity holds.
 *
 * History holds terminal rows only; a conversion that is still `pending` is read
 * from the working table (a few rows at a time), so a just-recorded conversion
 * counts as it did before. History is read first, then pending: a row that ends
 * between the two reads is missed for one request rather than counted twice.
 */
export type FunnelRange = ReturnType<typeof getCtwaFunnelInput.parse>

/** What narrows a request to integrations; the funnel and the export share it. */
type ScopeInput = Pick<
  FunnelRange,
  | "workspaceId"
  | "channel"
  | "integrationIds"
  | "integrationWhatsappId"
  | "integrationMessengerId"
  | "integrationInstagramId"
>

type HistoryScope = {
  /** Only events of this channel; omitted = every channel. */
  channel?: AdsConversionChannel
  /** Only these destinations; omitted = every destination. Never empty. */
  destinationKeys?: string[]
}

type IntegrationScope = { channel: MetaCapiChannel; integrationIds: string[] }

/**
 * The integrations a request narrows to, as the working-table filters read
 * them: a list applies to the request's channel and overrides the single ids;
 * otherwise every single id applies to its own channel. A row belongs to ONE
 * integration, so two scopes of different integrations match nothing.
 */
function integrationScopesOf(parsed: ScopeInput): IntegrationScope[] | null {
  if (parsed.integrationIds?.length) {
    const channel = metaCapiChannelSchema.safeParse(
      parsed.channel ?? DEFAULT_ADS_CONVERSION_CHANNEL,
    )
    // `facebook` has no integration column: a list on it matches nothing.
    return channel.success
      ? [{ channel: channel.data, integrationIds: parsed.integrationIds }]
      : null
  }
  const singles: { channel: MetaCapiChannel; id?: string }[] = [
    { channel: "whatsapp", id: parsed.integrationWhatsappId },
    { channel: "messenger", id: parsed.integrationMessengerId },
    { channel: "instagram", id: parsed.integrationInstagramId },
  ]

  return singles.flatMap(({ channel, id }) =>
    id ? [{ channel, integrationIds: [id] }] : [],
  )
}

/** Null when no event can match the request. */
async function resolveScope(
  parsed: ScopeInput,
  /** The channel the request filters on, defaults already applied; omitted = every channel. */
  channel: AdsConversionChannel | undefined,
  tx?: DatabaseClient,
): Promise<HistoryScope | null> {
  const scopes = integrationScopesOf(parsed)
  if (scopes === null) {
    return null
  }
  const keySets = await Promise.all(
    scopes.map(async ({ channel: scopeChannel, integrationIds }) => {
      const inboxIds = await conversionEventRepository.findInboxIds(
        {
          workspaceId: parsed.workspaceId,
          channel: scopeChannel,
          integrationIds,
        },
        tx,
      )
      return integrationIds.map((integrationId) =>
        metaDestinationKey({
          channel: scopeChannel,
          inboxId: inboxIds.get(integrationId) ?? null,
          integrationId,
        }),
      )
    }),
  )
  if (keySets.length === 0) {
    return { channel }
  }
  const [first = [], ...rest] = keySets
  const destinationKeys = first.filter((key) =>
    rest.every((keys) => keys.includes(key)),
  )

  return destinationKeys.length === 0 ? null : { channel, destinationKeys }
}

/** The funnel's channel filter: `allChannels` drops it, an omitted channel means the WhatsApp default. */
const funnelChannelOf = (
  parsed: FunnelRange,
): AdsConversionChannel | undefined =>
  parsed.allChannels
    ? undefined
    : (parsed.channel ?? DEFAULT_ADS_CONVERSION_CHANNEL)

const historyRange = (parsed: FunnelRange, scope: HistoryScope) => ({
  workspaceId: parsed.workspaceId,
  since: parsed.since,
  until: parsed.until,
  channel: scope.channel,
  destinationKeys: scope.destinationKeys,
  timezone: parsed.timezone,
})

const eventTypeOf = (event: string) =>
  adsConversionEventTypeValues.find((type) => type === event)

const channelOf = (channel: string): AdsConversionChannel | undefined => {
  const parsed = adsConversionChannelSchema.safeParse(channel)
  return parsed.success ? parsed.data : undefined
}

export async function readFunnelEvents(
  parsed: FunnelRange,
  tx?: DatabaseClient,
): Promise<AdsConversionEventCountByAd[]> {
  if (!(await isHistoryReady("adsConversion"))) {
    return await adsConversionEventRepository.countConversionEventsByAd(
      parsed,
      tx,
    )
  }
  assertWithinRawHistory(parsed.since)
  const scope = await resolveScope(parsed, funnelChannelOf(parsed), tx)
  if (!scope) {
    return []
  }
  const history = await conversionEventRepository.countFunnelByAd(
    historyRange(parsed, scope),
    tx,
  )
  const pending = await adsConversionEventRepository.countConversionEventsByAd(
    { ...parsed, onlyInFlight: true },
    tx,
  )

  return [
    ...history.flatMap((row) => {
      const eventType = eventTypeOf(row.event)
      return eventType
        ? [
            {
              adId: row.adId,
              eventType,
              count: row.count,
              purchaseValue: row.purchaseValue,
              ...(parsed.allChannels
                ? { channel: channelOf(row.channel) }
                : {}),
            },
          ]
        : []
    }),
    ...pending,
  ]
}

export async function readFunnelEventsByDay(
  parsed: FunnelRange,
  tx?: DatabaseClient,
): Promise<AdsConversionEventCountByDayAndAd[]> {
  if (!(await isHistoryReady("adsConversion"))) {
    return await adsConversionEventRepository.countConversionEventsByDayAndAd(
      parsed,
      tx,
    )
  }
  assertWithinRawHistory(parsed.since)
  const scope = await resolveScope(parsed, funnelChannelOf(parsed), tx)
  if (!scope) {
    return []
  }
  const history = await conversionEventRepository.countFunnelByDayAndAd(
    historyRange(parsed, scope),
    tx,
  )
  const pending =
    await adsConversionEventRepository.countConversionEventsByDayAndAd(
      { ...parsed, onlyInFlight: true },
      tx,
    )

  return [
    ...history.flatMap((row) => {
      const eventType = eventTypeOf(row.event)
      return eventType
        ? [
            {
              date: row.date,
              adId: row.adId,
              eventType,
              count: row.count,
              ...(parsed.allChannels
                ? { channel: channelOf(row.channel) }
                : {}),
            },
          ]
        : []
    }),
    ...pending,
  ]
}

/** Raw `capiStatus` of a history row: a skipped event keeps it as its reason. */
const rawCapiStatusOf = (
  status: string,
  statusReason: string | null,
): string | null => (status === "skipped" ? statusReason : status)

export async function readDeliveryCounts(
  parsed: FunnelRange,
  tx?: DatabaseClient,
): Promise<AdsConversionCapiStatusCount[]> {
  if (!(await isHistoryReady("adsConversion"))) {
    return await adsConversionEventRepository.countByCapiStatus(parsed, tx)
  }
  assertWithinRawHistory(parsed.since)
  const scope = await resolveScope(parsed, funnelChannelOf(parsed), tx)
  if (!scope) {
    return []
  }
  const history = await conversionEventRepository.countAdsByStatus(
    historyRange(parsed, scope),
    tx,
  )
  const pending = await adsConversionEventRepository.countByCapiStatus(
    { ...parsed, onlyInFlight: true },
    tx,
  )
  const counts = new Map<AdsConversionCapiStatus, number>()
  for (const row of history) {
    const raw = rawCapiStatusOf(row.status, row.statusReason)
    const capiStatus = adsConversionCapiStatusValues.find(
      (status) => status === raw,
    )
    if (capiStatus) {
      counts.set(capiStatus, (counts.get(capiStatus) ?? 0) + row.count)
    }
  }

  return [
    ...[...counts].map(([capiStatus, count]) => ({ capiStatus, count })),
    ...pending,
  ]
}

export type AdsExportPageInput = ScopeInput & {
  since: Date
  until: Date
  segment: "leads" | "purchases"
  adId?: string | null
  /** Add each row's channel (the "All channels" export). */
  withChannel?: boolean
  afterId?: string
  limit: number
}

const exportEventBySegment = {
  leads: "lead",
  purchases: "purchase",
} as const satisfies Record<AdsExportPageInput["segment"], string>

type ExportRow = ConversionAdsExportRow

/** The `(occurredAt, 'ac_' || id)` order both sources page in, ids compared by code unit. */
const compareExportRows = (a: ExportRow, b: ExportRow): number =>
  a.occurredAt.getTime() - b.occurredAt.getTime() ||
  (adsConversionEventPublicId(a.id) < adsConversionEventPublicId(b.id) ? -1 : 1)

/**
 * Where the page after `afterId` starts: the history row of that event, else its
 * working row (still pending, or from before the backfill), else the cursor is
 * not valid (400).
 */
async function resolveExportCursor(
  workspaceId: string,
  afterId: string,
  tx?: DatabaseClient,
): Promise<{ occurredAt: Date; id: string }> {
  const archived = await conversionEventRepository.findByOrigin(
    { workspaceId, originStore: "adsConversion", originId: afterId },
    tx,
  )
  const occurredAt =
    archived?.occurredAt ??
    (
      await adsConversionEventRepository.findWorkspaceEvent(
        { workspaceId, id: afterId },
        tx,
      )
    )?.occurredAt
  if (!occurredAt) {
    throw new ConversionsRequestError("invalidCursor")
  }

  return { occurredAt, id: adsConversionEventPublicId(afterId) }
}

/**
 * One page of the contacts behind Auto send leads or purchases, from history,
 * with the still-pending conversions merged in so the export, the retarget
 * audience and the funnel count the same events. The channel is the request's
 * own (`listExportRows` applies its WhatsApp default before calling); an
 * integration id narrows to that destination.
 */
export async function readAdsExportPage(
  input: AdsExportPageInput,
  tx?: DatabaseClient,
): Promise<{ rows: ExportRow[]; hasMore: boolean }> {
  assertWithinRawHistory(input.since)
  const scope = await resolveScope(input, input.channel, tx)
  if (!scope) {
    return { rows: [], hasMore: false }
  }
  const after = input.afterId
    ? await resolveExportCursor(input.workspaceId, input.afterId, tx)
    : undefined
  const history = await conversionEventRepository.listAdsExportRows(
    {
      workspaceId: input.workspaceId,
      since: input.since,
      until: input.until,
      channel: scope.channel,
      destinationKeys: scope.destinationKeys,
      event: exportEventBySegment[input.segment],
      adId: input.adId,
      after,
      limit: input.limit,
      withChannel: true,
    },
    tx,
  )
  const pending = await adsConversionEventRepository.listPendingExportRows(
    {
      workspaceId: input.workspaceId,
      segment: input.segment,
      since: input.since,
      until: input.until,
      adId: input.adId,
      channel: input.channel,
      integrationWhatsappId: input.integrationWhatsappId,
      integrationMessengerId: input.integrationMessengerId,
      integrationInstagramId: input.integrationInstagramId,
      after,
      limit: input.limit + 1,
    },
    tx,
  )
  const merged = [...history.rows, ...pending].sort(compareExportRows)
  const page = merged
    .slice(0, input.limit)
    .map(({ channel, ...row }) =>
      input.withChannel ? { ...row, channel } : row,
    )

  return {
    rows: page,
    hasMore:
      merged.length > input.limit ||
      history.hasMore ||
      pending.length > input.limit,
  }
}

/** Starts the sampled rollout comparison of `readFunnelEvents` against the working table. */
export const verifyFunnelEvents = (
  parsed: FunnelRange,
  history: AdsConversionEventCountByAd[],
) =>
  verifyReaderParity({
    reader: "ctwaFunnel",
    workspaceId: parsed.workspaceId,
    history,
    legacy: () =>
      adsConversionEventRepository.countConversionEventsByAd(parsed),
    keyOf: (row) => `${row.adId ?? ""}|${row.eventType}|${row.channel ?? ""}`,
    amountsOf: (row) => [row.count, Number(row.purchaseValue ?? 0)],
  })

export const verifyFunnelEventsByDay = (
  parsed: FunnelRange,
  history: AdsConversionEventCountByDayAndAd[],
) =>
  verifyReaderParity({
    reader: "ctwaFunnelTimeseries",
    workspaceId: parsed.workspaceId,
    history,
    legacy: () =>
      adsConversionEventRepository.countConversionEventsByDayAndAd(parsed),
    keyOf: (row) =>
      `${row.date}|${row.adId ?? ""}|${row.eventType}|${row.channel ?? ""}`,
    amountsOf: (row) => [row.count],
  })

export const verifyDeliveryCounts = (
  parsed: FunnelRange,
  history: AdsConversionCapiStatusCount[],
) =>
  verifyReaderParity({
    reader: "capiDeliverySummary",
    workspaceId: parsed.workspaceId,
    history,
    legacy: () => adsConversionEventRepository.countByCapiStatus(parsed),
    keyOf: (row) => row.capiStatus,
    amountsOf: (row) => [row.count],
  })
