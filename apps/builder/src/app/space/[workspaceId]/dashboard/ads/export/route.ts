import { listAllChannelExportRows, listExportRows } from "@chatbotx.io/business"
import { parseAnalyticsDateRange } from "@chatbotx.io/business/ads-analytics/date-range"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { clampToRawHistory } from "@chatbotx.io/database/partials"
import { adsConversionChannelSchema } from "@chatbotx.io/database/schema"
import { getIdFromParams, zodBigintAsString } from "@chatbotx.io/utils"
import { DEFAULT_ADS_CONVERSION_CHANNEL } from "@chatbotx.io/utils/channel"
import { type CsvCell, toCsvRow, UTF8_BOM } from "@chatbotx.io/utils/csv"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { z } from "zod"
import { canViewContactEmailAndPhone } from "@/features/contacts/permissions"
import { assertNotLimitedToAssignedContacts } from "@/features/conversions/lib/caller-scope"
import { requireWorkspacePermission } from "@/lib/auth/require-workspace-permission"

export const runtime = "nodejs"

const exportRequestSchema = z.object({
  segment: z.enum(["conversations", "leads", "purchases"]),
  adId: z.string().trim().min(1).nullable().optional(),
  integrationWhatsappId: zodBigintAsString().optional(),
  // `channel`/`integrationMessengerId`/`integrationInstagramId` widen this
  // beyond WhatsApp (Phase 6) — additive next to `integrationWhatsappId`,
  // omitted keeps every pre-Phase-6 caller's WhatsApp-only behavior
  // unchanged. Mirrors `ListAdsConversionExportRowsInput` (business schema).
  channel: adsConversionChannelSchema.optional(),
  integrationMessengerId: zodBigintAsString().optional(),
  integrationInstagramId: zodBigintAsString().optional(),
  from: z.string().trim().min(1),
  to: z.string().trim().min(1),
  // Viewer IANA timezone (mirrors `buildAdsExportHref`'s `tz` param) so the CSV
  // rows use the exact same [since, until] window as the on-screen dashboard
  // instead of silently reverting to UTC anchoring. Omitted/invalid resolves
  // to "UTC" in `resolveTimezone` — old export links keep working unchanged.
  tz: z.string().trim().max(64).optional(),
})

/**
 * Analytics-only "All channels" export mode (decision 6) — a SEPARATE schema
 * from `exportRequestSchema`, not a branch bolted onto it: no `channel`/
 * integration fields at all, since aggregating across every channel has no
 * single channel or integration to scope to. Validated independently of
 * `adsConversionChannelSchema` (which "all" is never a member of), so this
 * never touches — and can never weaken — the legacy schema's
 * "omitted = whatsapp" default.
 */
const allChannelExportRequestSchema = z.object({
  segment: z.enum(["conversations", "leads", "purchases"]),
  adId: z.string().trim().min(1).nullable().optional(),
  from: z.string().trim().min(1),
  to: z.string().trim().min(1),
  // See `exportRequestSchema.tz`.
  tz: z.string().trim().max(64).optional(),
})

const EXPORT_PAGE_SIZE = 500

type ExportSegment = z.infer<typeof exportRequestSchema>["segment"]

/**
 * The window to query, or null when nothing can match. Leads and purchases are
 * read from conversion history, which only reaches back to the raw retention
 * start, so `since` moves up to it (a range wholly before it is empty, not an
 * invalid range). Conversations come from the contact inboxes and are not
 * limited.
 */
function exportWindow(
  segment: ExportSegment,
  since: Date,
  until: Date,
): { since: Date; until: Date } | null {
  if (segment === "conversations") {
    return { since, until }
  }
  const start = clampToRawHistory(since)
  return start <= until ? { since: start, until } : null
}

type CsvExportRow = {
  id: string
  contactName: string | null
  phoneNumber: string | null
  adId: string | null
  occurredAt: Date
  channelLabel: string
}

/**
 * Shared CSV streaming mechanics for every export mode below — page through
 * `fetchPage` until it reports no further page, same cursor contract each
 * mode's `listExportRows`/`listAllChannelExportRows` call uses. `toCells`
 * lets each mode decide its own column set (the legacy CTWA export
 * intentionally has no channel column — see the GET handler), so this
 * streamer hard-codes neither the columns nor any channel.
 *
 * Pull-driven: one page is fetched only when the client has read the previous
 * one, so a slow download never buffers the whole export and a cancelled one
 * stops querying.
 *
 * Stops on `fetchPage`'s own `hasMore` flag rather than `rows.length <
 * EXPORT_PAGE_SIZE`: `hasMore` is derived from an over-fetch at the
 * repository layer (`listExportSegmentRows`), which is the only place that
 * knows whether another page exists independent of how many rows this page
 * happened to contain.
 *
 * Fields use the minimal (RFC 4180) dialect: the existing consumers of this
 * export read bare fields, so only the leading BOM (for Excel on Windows) is
 * new.
 */
function streamCsvResponse(input: {
  filename: string
  header: string[]
  toCells: (row: CsvExportRow) => CsvCell[]
  fetchPage: (
    afterId: string | undefined,
  ) => Promise<{ rows: CsvExportRow[]; hasMore: boolean }>
}): Response {
  const encoder = new TextEncoder()
  let afterId: string | undefined
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(`${UTF8_BOM}${toCsvRow(input.header, "minimal")}`),
      )
    },
    async pull(controller) {
      const { rows, hasMore } = await input.fetchPage(afterId)
      const chunk = rows
        .map((row) => toCsvRow(input.toCells(row), "minimal"))
        .join("")
      if (chunk) {
        controller.enqueue(encoder.encode(chunk))
      }

      afterId = rows.at(-1)?.id
      if (!(hasMore && afterId)) {
        controller.close()
      }
    },
  })

  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${input.filename}"`,
      "Cache-Control": "private, max-age=60",
    },
  })
}

// The channel-column cell set (explicit-channel + all-channel modes). The
// legacy omitted-channel export uses `legacyCells` (no channel column) to
// keep the pre-multichannel CSV SHAPE (column layout, header, filename
// pattern) that external consumers already parse. This is
// a shape guarantee only — it does NOT promise the same ROWS come back for
// a given URL. A legacy URL that carries a messenger/instagram integration
// id with no `channel` used to hit a contradictory predicate (whatsapp
// default + a foreign integration id) and silently return zero rows; it now
// correctly scopes to that integration and returns real rows, still in the
// unchanged 4-column legacy shape. See
// `apps/builder/__tests__/ads-analytics-export-route.test.ts`.
const channelCells = (row: CsvExportRow): CsvCell[] => [
  row.contactName,
  row.phoneNumber,
  row.adId,
  row.occurredAt.toISOString(),
  row.channelLabel,
]

const legacyCells = (row: CsvExportRow): CsvCell[] => [
  row.contactName,
  row.phoneNumber,
  row.adId,
  row.occurredAt.toISOString(),
]

export async function GET(
  request: Request,
  props: { params: Promise<{ workspaceId: string }> },
) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  const { targetWorkspaceMember: member } = await requireWorkspacePermission(
    workspaceId,
    "ads",
  )
  // Rows are the workspace's ad contacts, not the member's assigned ones.
  // A member limited to assigned contacts gets the same refusal as Conversions.
  try {
    await assertNotLimitedToAssignedContacts(member)
  } catch (error) {
    if (error instanceof ChatbotXException) {
      return Response.json(
        { code: error.code },
        { status: error.httpStatusCode },
      )
    }
    throw error
  }
  const canViewPhone = canViewContactEmailAndPhone(member.permissions)
  const rawParams = Object.fromEntries(new URL(request.url).searchParams)

  // Checked via the RAW query param (not `adsConversionChannelSchema`,
  // which "all" is never a member of) so a well-formed `channel=all`
  // request is routed here before ever reaching the legacy schema below —
  // the legacy omitted-`channel` param path stays unchanged.
  if (rawParams.channel === "all") {
    const parsed = allChannelExportRequestSchema.safeParse(rawParams)
    if (!parsed.success) {
      return Response.json({ code: "invalidRequest" }, { status: 400 })
    }

    const { since, until, from, to } = parseAnalyticsDateRange(parsed.data)
    const t = await getTranslations()
    const header = [
      t("ads.analytics.csv.contactName"),
      t("ads.analytics.csv.phone"),
      t("ads.analytics.csv.adId"),
      t("ads.analytics.csv.occurredAt"),
      t("ads.analytics.csv.channel"),
    ]

    // Channel-neutral filename (no single channel scopes this export).
    const filename = `ads-all-${parsed.data.segment}-${from}-${to}.csv`
    const range = exportWindow(parsed.data.segment, since, until)

    return streamCsvResponse({
      filename,
      header,
      toCells: channelCells,
      fetchPage: async (afterId) => {
        if (!range) {
          return { rows: [], hasMore: false }
        }
        const { rows, hasMore } = await listAllChannelExportRows({
          workspaceId,
          segment: parsed.data.segment,
          adId: parsed.data.adId,
          ...range,
          afterId,
          limit: EXPORT_PAGE_SIZE,
        })

        // Each row's REAL channel, not a single request-wide label — the
        // whole point of the "all channels" export mode.
        return {
          rows: rows.map((row) => ({
            id: row.id,
            contactName: row.contactName,
            phoneNumber: canViewPhone ? row.phoneNumber : null,
            adId: row.adId,
            occurredAt: row.occurredAt,
            channelLabel: row.channel
              ? t(`ads.conversionEvents.tabs.${row.channel}`)
              : "",
          })),
          hasMore,
        }
      },
    })
  }

  const parsed = exportRequestSchema.safeParse(rawParams)
  if (!parsed.success) {
    return Response.json({ code: "invalidRequest" }, { status: 400 })
  }

  const { since, until, from, to } = parseAnalyticsDateRange(parsed.data)
  const t = await getTranslations()
  // Label-only resolution: the CSV column/filename need SOME channel word
  // even for a fully-unscoped legacy request. The query-scoping default (used
  // when the service call omits both `channel` and every integration id) now
  // lives in `listExportRows` — a single shared rule
  // instead of two divergent copies (see AGENTS.md invariant on
  // `data-access.md`'s "no app-layer file holds a rule a worker/public API
  // would also need"). This local mirrors that same default purely for
  // display, and is never sent to the service.
  const labelChannel = parsed.data.channel ?? DEFAULT_ADS_CONVERSION_CHANNEL

  // OUTPUT format is keyed on whether the request carried a `channel` param at
  // all, NOT on the resolved value. An omitted-channel request is a legacy/
  // external consumer that already parses the original 4-column `ctwa-*.csv`;
  // it must keep that shape (no channel column, `ctwa-` filename). Every
  // in-app export href sends `channel` explicitly (`buildAdsExportHref`), so the
  // new 5-column `ads-<channel>-*.csv` format only reaches the new UI.
  const isLegacyExport = parsed.data.channel === undefined
  const channelLabel = t(`ads.conversionEvents.tabs.${labelChannel}`)
  const header = isLegacyExport
    ? [
        t("ads.analytics.csv.contactName"),
        t("ads.analytics.csv.phone"),
        t("ads.analytics.csv.adId"),
        t("ads.analytics.csv.occurredAt"),
      ]
    : [
        t("ads.analytics.csv.contactName"),
        t("ads.analytics.csv.phone"),
        t("ads.analytics.csv.adId"),
        t("ads.analytics.csv.occurredAt"),
        t("ads.analytics.csv.channel"),
      ]
  const filename = isLegacyExport
    ? `ctwa-${parsed.data.segment}-${from}-${to}.csv`
    : `ads-${labelChannel}-${parsed.data.segment}-${from}-${to}.csv`

  const range = exportWindow(parsed.data.segment, since, until)

  return streamCsvResponse({
    filename,
    header,
    toCells: isLegacyExport ? legacyCells : channelCells,
    fetchPage: async (afterId) => {
      if (!range) {
        return { rows: [], hasMore: false }
      }
      // `channel` is passed through as the request sent it (undefined stays
      // undefined) — the query-scoping default for the fully-unscoped case
      // now lives in `listExportRows`, not here.
      const { rows, hasMore } = await listExportRows({
        workspaceId,
        segment: parsed.data.segment,
        adId: parsed.data.adId,
        integrationWhatsappId: parsed.data.integrationWhatsappId,
        channel: parsed.data.channel,
        integrationMessengerId: parsed.data.integrationMessengerId,
        integrationInstagramId: parsed.data.integrationInstagramId,
        ...range,
        afterId,
        limit: EXPORT_PAGE_SIZE,
      })

      return {
        rows: rows.map((row) => ({
          id: row.id,
          contactName: row.contactName,
          phoneNumber: canViewPhone ? row.phoneNumber : null,
          adId: row.adId,
          occurredAt: row.occurredAt,
          channelLabel,
        })),
        hasMore,
      }
    },
  })
}
