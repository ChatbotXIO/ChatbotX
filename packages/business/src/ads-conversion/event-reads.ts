import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  adsConversionEventRepository,
  contactConversionRepository,
  conversionEventRepository,
  type FindWorkspaceEventInput,
} from "@chatbotx.io/database/repositories"
import type { AdsConversionEventModel } from "@chatbotx.io/database/types"
import { DEFAULT_ADS_CONVERSION_CHANNEL } from "@chatbotx.io/utils/channel"
import { isHistoryReady } from "../conversions/history-readiness"
import { adsConversionEventFromHistory } from "../conversions/history-row"
import { ChatbotXException } from "../errors"
import { readAdsExportPage } from "./history-readers"
import {
  type ListAdsConversionExportRowsInput,
  type ListAllChannelAdsExportRowsInput,
  type ListRetargetContactsInput,
  listAdsConversionExportRowsInput,
  listAllChannelAdsExportRowsInput,
  listRetargetContactsInput,
  type RetargetSource,
} from "./schema"

/**
 * `buildCtwaSegmentPredicate` (`ctwa-retarget.ts`) applies NO channel
 * filter when both `channel` and every integration id are omitted — that
 * contract is correct for a saved contact filter ("any channel"), but an
 * export request expects rows scoped to one channel. Default only in that
 * fully-unscoped case; an explicit `channel`, or any integration id
 * (messenger/instagram included), is left untouched so it keeps resolving
 * its own channel. `listRetargetContacts` deliberately does NOT apply this
 * default — the worker's audience sync follows the saved filter's "any
 * channel" semantics when unscoped.
 */
export function listExportRows(
  input: ListAdsConversionExportRowsInput,
  tx?: DatabaseClient,
) {
  const parsed = listAdsConversionExportRowsInput.parse(input)
  const channel =
    parsed.channel ??
    (parsed.integrationWhatsappId ||
    parsed.integrationMessengerId ||
    parsed.integrationInstagramId
      ? undefined
      : DEFAULT_ADS_CONVERSION_CHANNEL)

  return listExportPage({ ...parsed, channel }, tx)
}

/**
 * Single-event read, workspace-scoped, for the public
 * `GET /v1/ads/conversions/{id}` endpoint — a `GET` by id owns the
 * not-found contract itself (mirrors `findOrFail` for conversion rules)
 * rather than letting the handler return `findWorkspaceEvent`'s bare
 * `null` as a 200.
 */
export async function findWorkspaceEventOrFail(
  input: FindWorkspaceEventInput,
  tx?: DatabaseClient,
): Promise<AdsConversionEventModel> {
  const event =
    (await adsConversionEventRepository.findWorkspaceEvent(input, tx)) ??
    (await findArchivedEvent(input, tx))
  if (!event) {
    throw new ChatbotXException(
      "Ads conversion event not found",
      "notFound",
      404,
    )
  }
  return event
}

/**
 * An event whose working row was pruned, from its history row. Fields the
 * history does not keep read as `null` (the click id is available for about
 * 8 days after the event).
 */
async function findArchivedEvent(
  input: FindWorkspaceEventInput,
  tx?: DatabaseClient,
): Promise<AdsConversionEventModel | null> {
  if (!(await isHistoryReady("adsConversion"))) {
    return null
  }
  const archived = await conversionEventRepository.findByOrigin(
    {
      workspaceId: input.workspaceId,
      originStore: "adsConversion",
      originId: input.id,
    },
    tx,
  )

  return archived ? adsConversionEventFromHistory(archived) : null
}

/**
 * Analytics-only "All channels" export (decision 6) — a SEPARATE method
 * from `listExportRows`, parsed by the dedicated
 * `listAllChannelAdsExportRowsInput` schema (no `channel`/integration
 * fields at all), rather than an `allChannels` branch bolted onto
 * `listExportRows`. `listExportRows`'s legacy omitted-`channel` param path
 * stays byte-unchanged.
 */
export function listAllChannelExportRows(
  input: ListAllChannelAdsExportRowsInput,
  tx?: DatabaseClient,
) {
  const parsed = listAllChannelAdsExportRowsInput.parse(input)
  return listExportPage({ ...parsed, allChannels: true }, tx)
}

/**
 * Where a retarget audience is read from: the per-contact summary once the
 * history backfill is done, the working table before. The two page by
 * different cursors (contact id, event id), so a run resolves this once and
 * passes it to every page rather than letting it flip between pages.
 */
export async function resolveRetargetSource(): Promise<RetargetSource> {
  return (await isHistoryReady("adsConversion")) ? "summary" : "workingTable"
}

export async function listRetargetContacts(
  input: ListRetargetContactsInput,
  tx?: DatabaseClient,
) {
  return await listRetargetPage(listRetargetContactsInput.parse(input), tx)
}

/**
 * One page of a retarget audience. Leads and purchases come from the
 * per-contact summary once the history backfill is done, the very rows the
 * `ctwaRetarget` contact filter selects, with no age limit, so the audience
 * equals the filter. Before that, and for conversations, the working table.
 */
async function listRetargetPage(
  input: ReturnType<typeof listRetargetContactsInput.parse>,
  tx?: DatabaseClient,
) {
  if (input.source === "summary" && input.segment !== "conversations") {
    return await contactConversionRepository.listContactsBySegment(
      { ...input, segment: input.segment },
      tx,
    )
  }

  // The working-table read, whatever the history state: the run chose it.
  return await adsConversionEventRepository.listExportSegmentRows(input, tx)
}

/**
 * The contacts behind a conversion segment. Conversations are read from the
 * contact inboxes; leads and purchases from the Conversions history, because
 * the working table keeps only the last days.
 */
async function listExportPage(
  input: Parameters<
    typeof adsConversionEventRepository.listExportSegmentRows
  >[0],
  tx?: DatabaseClient,
) {
  if (
    input.segment === "conversations" ||
    !(await isHistoryReady("adsConversion"))
  ) {
    return await adsConversionEventRepository.listExportSegmentRows(input, tx)
  }

  return await readAdsExportPage(
    {
      ...input,
      segment: input.segment,
      withChannel: input.allChannels,
    },
    tx,
  )
}
