import { isBigintId } from "@chatbotx.io/utils/bigint-id"
import {
  type MetaCapiChannel,
  metaCapiChannelSchema,
} from "@chatbotx.io/utils/meta-capi"
import { z } from "zod"

/** What a destination is, for the seller: a Page, an account or a number. */
export const conversionDestinationKindSchema = z.enum([
  "messengerPage",
  "instagramAccount",
  "whatsappNumber",
  "googleAdsAccount",
  "tiktokPixel",
])
export type ConversionDestinationKind = z.infer<
  typeof conversionDestinationKindSchema
>

export const CONVERSION_DESTINATION_KEY_MAX_LENGTH = 200

/** A destination key as every Conversions and Auto send input takes it. */
export const destinationKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(CONVERSION_DESTINATION_KEY_MAX_LENGTH)

type DestinationInput = {
  channel: string
  inboxId: string | null
  integrationId: string
}

/**
 * `meta:{channel}:{inboxId}`. A destination whose integration is gone has no
 * inbox to name, so it is keyed `meta:{channel}:integration:{integrationId}` and
 * keeps its history. Anything that parses a destination key (the Phase 5
 * `destinationKey` resolver) must accept both shapes: the second has the literal
 * segment `integration` before the id and resolves to no live destination.
 */
export const metaDestinationKey = (input: DestinationInput): string =>
  `meta:${input.channel}:${input.inboxId ?? `integration:${input.integrationId}`}`

const GOOGLE_KEY_PATTERN = /^googleAds:(?:(\d+)|disconnected)$/

/** `googleAds:{integrationId}`; a disconnected account keeps its events under `googleAds:disconnected`. */
export const googleAdsDestinationKey = (
  integrationGoogleAdsId: string | null,
): string => `googleAds:${integrationGoogleAdsId ?? "disconnected"}`

const TIKTOK_KEY_PREFIX = "tiktok:"

/** `tiktok:{pixelCode}`: the pixel a TikTok event went to (kept on the event). */
export const tiktokDestinationKey = (pixelCode: string): string =>
  `${TIKTOK_KEY_PREFIX}${pixelCode}`

/** The pixel code of a `tiktokDestinationKey`; null for any other key. */
export const parseTiktokDestinationKey = (key: string): string | null =>
  key.startsWith(TIKTOK_KEY_PREFIX) && key.length > TIKTOK_KEY_PREFIX.length
    ? key.slice(TIKTOK_KEY_PREFIX.length)
    : null

/**
 * The one parser of `googleAdsDestinationKey`'s output: the account id, `null`
 * for the disconnected key, and `undefined` for a key that is not a Google one.
 */
export const parseGoogleAdsDestinationKey = (
  key: string,
): { integrationGoogleAdsId: string | null } | undefined => {
  const match = GOOGLE_KEY_PATTERN.exec(key)
  const id = match?.[1]
  // An id past the bigint range names nothing and would fail the cast in SQL.
  if (!match || (id !== undefined && !isBigintId(id))) {
    return
  }
  return { integrationGoogleAdsId: id ?? null }
}

/** The destination a Meta key names: by inbox, or by integration when the inbox is gone. */
type ParsedMetaDestinationKey = {
  channel: MetaCapiChannel
  ref: { inboxId: string } | { integrationId: string }
}

const metaDestinationKeyPattern =
  /^meta:(messenger|instagram|whatsapp):(?:integration:(\d+)|(\d+))$/

/**
 * The one parser of `metaDestinationKey`'s output. Both shapes are accepted;
 * a key naming only an integration belongs to a destination whose inbox is
 * gone, so a write path resolves it to nothing. Anything else is null.
 */
export function parseMetaDestinationKey(
  key: string,
): ParsedMetaDestinationKey | null {
  const match = metaDestinationKeyPattern.exec(key)
  if (!match) {
    return null
  }
  const channel = metaCapiChannelSchema.parse(match[1])
  const [, , integrationId, inboxId] = match
  // An id past the bigint range names nothing and would fail the cast in SQL.
  if (integrationId) {
    return isBigintId(integrationId)
      ? { channel, ref: { integrationId } }
      : null
  }
  return inboxId && isBigintId(inboxId) ? { channel, ref: { inboxId } } : null
}

/** The channel and inbox a Meta key names; null for any other key, or one that names only an integration. */
export function inboxOfDestinationKey(
  key: string,
): { channel: MetaCapiChannel; inboxId: string } | null {
  const parsed = parseMetaDestinationKey(key)
  return parsed && "inboxId" in parsed.ref
    ? { channel: parsed.channel, inboxId: parsed.ref.inboxId }
    : null
}

/** Key of a destination in the per-page maps: the channel and the integration or inbox id. */
export const destinationRefKey = (
  channel: MetaCapiChannel,
  id: string,
): string => `${channel}:${id}`

/** What each Meta channel's destination is called for a seller; one exhaustive map. */
export const destinationKindByChannel = {
  messenger: "messengerPage",
  instagram: "instagramAccount",
  whatsapp: "whatsappNumber",
} as const satisfies Record<MetaCapiChannel, ConversionDestinationKind>
