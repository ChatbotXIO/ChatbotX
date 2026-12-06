import { createId } from "@chatbotx.io/utils"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import type {
  HashedCapiUserData,
  PurchaseContentItem,
} from "@chatbotx.io/utils/meta-capi"
import { canonicalDecimal } from "../conversions/decimal"

/**
 * Bump when the canonical payload below changes: a stored hash of another
 * version is never compared, so a replay across a deploy cannot turn into a
 * false conflict.
 */
export const REQUEST_HASH_VERSION = 2

/** The version of the offline caller payload (`computeCallerRequestHashes`): its own label, `c<n>`. */
const CALLER_REQUEST_HASH_VERSION = 2

/** Versions whose canonical payload this code can still recompute, newest first. */
const HASH_VERSIONS = [2, 1] as const
type HashVersion = (typeof HASH_VERSIONS)[number]

/** What identifies an offline / import / resend request for replay-or-conflict. */
export type CanonicalRequest = {
  channel: string
  /**
   * The Meta resource the dataset belongs to (Page, Instagram account, WABA), not
   * the local integration: deleting and reconnecting the channel keeps the hash.
   */
  resourceId: string
  eventName: string
  actionSource: string
  /** Only an `occurredAt` the caller sent; a server default (now) differs per retry and is never hashed. */
  explicitOccurredAt: Date | null
  value: string | null
  currency: string | null
  orderId: string | null
  /** The chat conversation the event is attributed to; null for an in-store sale. */
  contactInboxId: string | null
  userData: HashedCapiUserData | null
  contentIds: string[] | null
  /** Order lines with quantities and prices; part of the payload from version 2. */
  contents: PurchaseContentItem[] | null
}

const sortedValues = (values: readonly string[] | undefined): string[] =>
  [...(values ?? [])].sort()

const canonicalContents = (
  contents: readonly PurchaseContentItem[] | null,
): (string | number)[][] | null =>
  contents === null
    ? null
    : contents
        .map((item) => [
          item.id,
          item.quantity,
          canonicalDecimal(String(item.itemPrice)),
        ])
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))

/** The fixed-order array each version hashes; a later version only appends. */
const canonicalPayload = (
  request: CanonicalRequest,
  version: HashVersion,
): unknown[] => {
  const base = [
    request.channel,
    request.resourceId,
    request.eventName,
    request.actionSource,
    request.explicitOccurredAt?.toISOString() ?? null,
    request.value === null ? null : canonicalDecimal(request.value),
    request.currency,
    request.orderId,
    request.contactInboxId,
    sortedValues(request.userData?.em),
    sortedValues(request.userData?.ph),
    request.contentIds === null ? null : sortedValues(request.contentIds),
  ]
  return version === 1 ? base : [...base, canonicalContents(request.contents)]
}

/** The request hashed under every version still comparable, keyed by version prefix. */
export type RequestHashes = {
  /** What a new row stores. */
  current: string
  /** `v<n>:<hex>` for each comparable version. */
  byVersion: Record<string, string>
}

/**
 * SHA-256 of the versioned canonical payload, prefixed with the version
 * (`v2:<hex>`). The payload is a fixed-order array, so key order never matters;
 * amounts are compared as numbers, identifiers and lines as sorted sets. The
 * older versions are computed too, so a row stored before lines were hashed
 * still compares by the fields it was hashed with.
 */
export async function computeRequestHashes(
  request: CanonicalRequest,
): Promise<RequestHashes> {
  const entries = await Promise.all(
    HASH_VERSIONS.map(
      async (version) =>
        [
          `v${version}`,
          `v${version}:${await sha256Hex(JSON.stringify(canonicalPayload(request, version)))}`,
        ] as const,
    ),
  )
  const byVersion = Object.fromEntries(entries)
  const current = byVersion[`v${REQUEST_HASH_VERSION}`]
  if (!current) {
    throw new Error("The current request hash version is not computed")
  }
  return { current, byVersion }
}

/**
 * Whether a stored hash says "the same request": it is compared with the
 * request's hash of the SAME version. No hash, or a version this code does not
 * know, never conflicts.
 */
export const isSameRequestHash = (
  stored: string | null,
  hashes: RequestHashes,
): boolean => {
  const version = stored?.split(":")[0]
  const computed = version ? hashes.byVersion[version] : undefined
  return stored === null || computed === undefined || stored === computed
}

/**
 * What the caller of the offline route said, as it said it. Nothing the server
 * resolves from it is in here (the customer kind, the name the event goes out
 * under, the chat, the contact's own email or phone), so an identical request
 * keeps one hash however the resolution changes between two calls.
 */
export type CallerRequest = {
  channel: string
  /** The Meta resource of the destination, as in `CanonicalRequest`. */
  resourceId: string
  /** `event` as named, and `customName` for a custom one. */
  event: string
  customName: string | null
  explicitOccurredAt: Date | null
  value: string | null
  currency: string | null
  orderNumber: number | null
  externalOrderId: string | null
  products:
    | readonly {
        productId?: string
        name?: string
        quantity: number
        price: number
      }[]
    | null
  /** The `id:` / `phone:` / `email:` identifier given, if any. */
  contact: string | null
  /** Hashes of the plain email / phone the caller sent. */
  userData: HashedCapiUserData | null
}

/**
 * The hash of a caller's offline request. Its payload is the request as the caller
 * sent it, a different shape from the resolved request the import and manual routes
 * hash with `computeRequestHashes`, so it carries its own version label (`c<n>`):
 * the two are not comparable, and a stored hash of the other kind never conflicts
 * (the same external `eventId` sent through the API and then a file is one
 * conversion, a replay).
 */
export async function computeCallerRequestHashes(
  request: CallerRequest,
): Promise<RequestHashes> {
  const payload = [
    "offlineRequest",
    request.channel,
    request.resourceId,
    request.event,
    request.customName,
    request.explicitOccurredAt?.toISOString() ?? null,
    request.value === null ? null : canonicalDecimal(request.value),
    request.currency,
    request.orderNumber,
    request.externalOrderId,
    request.products === null
      ? null
      : request.products
          .map((product) => [
            product.productId ?? null,
            product.name ?? null,
            product.quantity,
            canonicalDecimal(String(product.price)),
          ])
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    request.contact,
    sortedValues(request.userData?.em),
    sortedValues(request.userData?.ph),
  ]
  const version = `c${CALLER_REQUEST_HASH_VERSION}`
  const current = `${version}:${await sha256Hex(JSON.stringify(payload))}`
  return { current, byVersion: { [version]: current } }
}

const DERIVED_EVENT_ID_LENGTH = 40

export type DerivedEventId = {
  eventId: string
  /** False when a retry of the same call may create another conversion. */
  deduplicated: boolean
}

/**
 * The idempotency key of one event: the explicit `eventId`; else, when the
 * caller names an order, a key derived from the destination, the order and the
 * event (never from a time the server chooses, so a retry is a replay); else a
 * generated one that dedups nothing.
 */
export async function deriveEventId(input: {
  explicitEventId?: string
  /** The Meta resource of the destination (see `CanonicalRequest.resourceId`). */
  resourceId: string
  /** `orderNumber` or `externalOrderId`, already prefixed by its kind. */
  orderIdentifier?: string
  eventKey: string
}): Promise<DerivedEventId> {
  if (input.explicitEventId) {
    return { eventId: input.explicitEventId, deduplicated: true }
  }
  if (input.orderIdentifier) {
    const digest = await sha256Hex(
      JSON.stringify([input.resourceId, input.orderIdentifier, input.eventKey]),
    )
    return {
      eventId: `ord-${digest.slice(0, DERIVED_EVENT_ID_LENGTH)}`,
      deduplicated: true,
    }
  }
  return { eventId: `gen-${createId()}`, deduplicated: false }
}
