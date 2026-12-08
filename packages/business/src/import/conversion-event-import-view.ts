import type {
  ConversionEventImportFailureCode,
  ImportStatus,
} from "@chatbotx.io/database/partials"
import {
  importRepository,
  metaCapiDestinationRepository,
} from "@chatbotx.io/database/repositories"
import { destinationRefKey } from "../conversions/destination-key"
import { resolveInboxDestinations } from "../conversions/destination-ref"
import type { ConversionDestinationRef } from "../conversions/schema"
import {
  type ConversionActor,
  resolveConversionActor,
} from "../conversions/schema"
import { notFoundException } from "../errors"
import { importService } from "./service"

type ImportRow = NonNullable<Awaited<ReturnType<typeof importService.find>>>

/** A conversion-events import as the public and private reads return it. */
export type ConversionEventImportView = ImportRow & {
  /** The destination the import sends to; null once its inbox is gone. */
  destinationKey: string | null
  /** The same destination named (key, kind, name), so a client never pages through every destination to label an import. */
  destination: ConversionDestinationRef | null
  /** Why the import failed as a whole (`failed` only): a stable code the UI translates. */
  failureCode: ConversionEventImportFailureCode | null
  /** Rows by what became of them (`matched`, `offline`, `duplicate`, ...); empty until the run counts them. */
  countsByReason: NonNullable<
    Awaited<
      ReturnType<typeof importRepository.findConversionEventDetails>
    >[number]["resultSummary"]["countsByReason"]
  >
  /** A preview: nothing was stored or sent. */
  dryRun: boolean
  /** A stop was asked for and the run has not ended yet. */
  cancelRequested: boolean
  /** Who started it (`resolveConversionActor`): a member, `api` for an API token, null for an import that predates the marker or a member who is gone. */
  startedBy: ConversionActor
}

/**
 * Adds what only a conversion-events import has to a page of the shared list
 * rows: its settings and counts (one keyed read of the page) and the key of its
 * destination (one keyed read per channel, by the page's inboxes).
 */
async function withConversionDetails(
  workspaceId: string,
  rows: ImportRow[],
): Promise<ConversionEventImportView[]> {
  const details = await importRepository.findConversionEventDetails({
    workspaceId,
    ids: rows.map(({ id }) => id),
  })
  const detailsById = new Map(details.map((detail) => [detail.id, detail]))
  const inboxes = await metaCapiDestinationRepository.listByInboxIds({
    workspaceId,
    inboxIds: [
      ...new Set(details.flatMap(({ inboxId }) => (inboxId ? [inboxId] : []))),
    ],
  })
  const refs = await resolveInboxDestinations(
    workspaceId,
    inboxes.map(({ channel, inboxId }) => ({ channel, inboxId })),
  )
  const destinationByInbox = new Map(
    inboxes.map(({ channel, inboxId }) => [
      inboxId,
      refs.get(destinationRefKey(channel, inboxId)) ?? null,
    ]),
  )
  return rows.map((row) => {
    const detail = detailsById.get(row.id)
    const destination = detail?.inboxId
      ? (destinationByInbox.get(detail.inboxId) ?? null)
      : null
    return {
      ...row,
      destinationKey: destination?.key ?? null,
      destination,
      failureCode: detail?.resultSummary.failureCode ?? null,
      countsByReason: detail?.resultSummary.countsByReason ?? {},
      dryRun: detail?.dryRun ?? false,
      cancelRequested: Boolean(detail?.cancelRequestedAt),
      startedBy: resolveConversionActor(
        detail?.startedVia,
        detail?.startedByName ?? null,
      ),
    }
  })
}

export async function listConversionEventImports(input: {
  workspaceId: string
  status?: ImportStatus
  keyword?: string | null
  page?: number
  perPage?: number
  sort?: { id: string; desc: boolean }[]
}): Promise<{ data: ConversionEventImportView[]; pageCount: number }> {
  const { data, pageCount } = await importService.list({
    ...input,
    type: "conversionEvents",
  })
  return {
    data: await withConversionDetails(input.workspaceId, data),
    pageCount,
  }
}

/** One conversion-events import of the workspace, or null. */
export async function findConversionEventImport(input: {
  workspaceId: string
  id: string
}): Promise<ConversionEventImportView | null> {
  const row = await importService.find({ ...input, type: "conversionEvents" })
  if (!row) {
    return null
  }
  const [view] = await withConversionDetails(input.workspaceId, [row])
  return view ?? null
}

/** A page of conversion imports, tagged as the resource schema expects. */
export async function listConversionImportsView(
  input: Parameters<typeof listConversionEventImports>[0],
) {
  const { data, pageCount } = await listConversionEventImports(input)
  return {
    data: data.map((row) => ({ ...row, type: "conversionEvents" as const })),
    pageCount,
  }
}

/** One conversion import as the public and private reads return it; an import that is not the workspace's is `notFound`. */
export async function getConversionImportView(input: {
  workspaceId: string
  id: string
}) {
  const imported = await findConversionEventImport(input)
  if (!imported) {
    throw notFoundException("Import not found")
  }
  return { ...imported, type: "conversionEvents" as const }
}
