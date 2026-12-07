import {
  conversionEventRepository,
  metaCapiDestinationRepository,
} from "@chatbotx.io/database/repositories"
import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import {
  destinationKindByChannel,
  destinationRefKey,
  metaDestinationKey,
  parseGoogleAdsDestinationKey,
  parseMetaDestinationKey,
} from "./destination-key"
import { ConversionsRequestError } from "./errors"
import type { ResolvedDestination } from "./event-sources"
import type { ConversionDestinationRef } from "./schema"

/**
 * The destination each integration is, for a page of Auto send rules: one keyed
 * read of the inboxes per channel, then one keyed read of the names, whatever
 * the page holds. An integration that is gone keeps its key (the history one)
 * and has no name.
 */
export async function resolveIntegrationDestinations(
  workspaceId: string,
  integrations: { channel: MetaCapiChannel; integrationId: string }[],
): Promise<Map<string, ConversionDestinationRef>> {
  const channels = [...new Set(integrations.map(({ channel }) => channel))]
  const inboxByIntegration = new Map<string, string | null>()
  await Promise.all(
    channels.map(async (channel) => {
      const found = await conversionEventRepository.findInboxIds({
        workspaceId,
        channel,
        integrationIds: [
          ...new Set(
            integrations.flatMap((entry) =>
              entry.channel === channel ? [entry.integrationId] : [],
            ),
          ),
        ],
      })
      for (const [id, inboxId] of found) {
        inboxByIntegration.set(destinationRefKey(channel, id), inboxId)
      }
    }),
  )
  const labels = await conversionEventRepository.resolveLabels({
    workspaceId,
    inboxes: [
      ...new Map(
        integrations.flatMap(({ channel, integrationId }) => {
          const inboxId = inboxByIntegration.get(
            destinationRefKey(channel, integrationId),
          )
          return inboxId
            ? [
                [
                  destinationRefKey(channel, inboxId),
                  { channel, inboxId },
                ] as const,
              ]
            : []
        }),
      ).values(),
    ],
  })

  return new Map(
    integrations.map(({ channel, integrationId }) => {
      const inboxId =
        inboxByIntegration.get(destinationRefKey(channel, integrationId)) ??
        null
      return [
        destinationRefKey(channel, integrationId),
        {
          key: metaDestinationKey({ channel, inboxId, integrationId }),
          kind: destinationKindByChannel[channel],
          name: inboxId
            ? (labels.destinations[destinationRefKey(channel, inboxId)] ?? null)
            : null,
        },
      ]
    }),
  )
}

/** The destination of each inbox, by `destinationRefKey`: names for a page of imports (the inbox is what an import stores). */
export async function resolveInboxDestinations(
  workspaceId: string,
  inboxes: { channel: MetaCapiChannel; inboxId: string }[],
): Promise<Map<string, ConversionDestinationRef>> {
  const labels = await conversionEventRepository.resolveLabels({
    workspaceId,
    inboxes,
  })

  return new Map(
    inboxes.map(({ channel, inboxId }) => [
      destinationRefKey(channel, inboxId),
      {
        key: metaDestinationKey({ channel, inboxId, integrationId: "" }),
        kind: destinationKindByChannel[channel],
        name: labels.destinations[destinationRefKey(channel, inboxId)] ?? null,
      },
    ]),
  )
}

// ------------------------------------------------------------ destinations

/** An inbox-keyed Meta destination: its integration still has to be looked up. */
type InboxDestinationKey = {
  destinationKey: string
  channel: NonNullable<ReturnType<typeof parseMetaDestinationKey>>["channel"]
  inboxId: string
}

/** What a key names without reading the database; only an inbox key needs a lookup. */
function readDestinationKey(
  destinationKey: string,
): ResolvedDestination | InboxDestinationKey {
  const google = parseGoogleAdsDestinationKey(destinationKey)
  if (google) {
    return { kind: "googleAds", destinationKey, ...google }
  }
  const parsed = parseMetaDestinationKey(destinationKey)
  if (!parsed) {
    throw new ConversionsRequestError("destinationNotFound")
  }
  if ("integrationId" in parsed.ref) {
    return {
      kind: "meta",
      destinationKey,
      integration: {
        channel: parsed.channel,
        integrationId: parsed.ref.integrationId,
      },
    }
  }
  return {
    destinationKey,
    channel: parsed.channel,
    inboxId: parsed.ref.inboxId,
  }
}

const metaDestinationOf = (
  destinationKey: string,
  row: {
    channel: InboxDestinationKey["channel"]
    integrationId: string
  } | null,
): ResolvedDestination => ({
  kind: "meta",
  destinationKey,
  integration: row
    ? { channel: row.channel, integrationId: row.integrationId }
    : null,
})

/** Several keys with one workspace-scoped read for all their inboxes, however many keys are named. */
export async function resolveDestinations(input: {
  workspaceId: string
  destinationKeys: string[]
}): Promise<ResolvedDestination[]> {
  const reads = input.destinationKeys.map(readDestinationKey)
  const rows = await metaCapiDestinationRepository.listByInboxIds({
    workspaceId: input.workspaceId,
    inboxIds: [
      ...new Set(
        reads.flatMap((read) => ("inboxId" in read ? [read.inboxId] : [])),
      ),
    ],
  })
  return reads.map((read) =>
    "inboxId" in read
      ? metaDestinationOf(
          read.destinationKey,
          rows.find(
            (row) =>
              row.channel === read.channel && row.inboxId === read.inboxId,
          ) ?? null,
        )
      : read,
  )
}
