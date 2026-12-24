import type { ContactActivityAdProvider } from "@chatbotx.io/database/partials"
import { bumpMutationGeneration } from "../ads-analytics/mutation-generation"
import { logger } from "../logger"
import type { RefusedCode } from "./refusal"
import { type Reservation, reserveObjectChange } from "./reservation"

export type HeldSlots = Map<string, Reservation & { kind: "held" }>

/**
 * Every object's change slot (per network and object), taken right before the
 * send and held while it is in flight, so two of our writes never change one
 * object at once. For networks that document no minimum time between two
 * changes of one object (Google, TikTok) the slots are freed when the send is
 * done, not cooled down.
 */
export async function reserveAll(
  network: ContactActivityAdProvider,
  ids: readonly string[],
): Promise<{ held: HeldSlots; refused: Map<string, RefusedCode> }> {
  const held: HeldSlots = new Map()
  const refused = new Map<string, RefusedCode>()
  for (const id of ids) {
    try {
      const reservation = await reserveObjectChange(network, id)
      if (reservation.kind === "held") {
        held.set(id, reservation)
      } else {
        refused.set(id, {
          code: "tooSoon",
          retryAfterSeconds: reservation.retryAfterSeconds,
        })
      }
    } catch (err) {
      logger.warn({ err, id }, "Ads status write: change slot unavailable")
      refused.set(id, { code: "providerUnavailable" })
    }
  }
  return { held, refused }
}

export const releaseAll = async (held: HeldSlots): Promise<void> => {
  await Promise.all(
    [...held.values()].map((reservation) =>
      reservation.release().catch(() => undefined),
    ),
  )
}

/** Moves the account's generation after the write; a failure is logged (the caches then expire on their own TTL). */
export async function bumpAfter(
  network: ContactActivityAdProvider,
  adAccountId: string,
): Promise<void> {
  try {
    await bumpMutationGeneration(network, adAccountId)
  } catch (err) {
    logger.error(
      { err, adAccountId },
      "Ads status write: mutation generation not moved after the write",
    )
  }
}
