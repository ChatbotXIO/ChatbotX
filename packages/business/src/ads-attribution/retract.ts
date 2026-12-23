import type { DatabaseClient } from "@chatbotx.io/database/client"
import { advertisingAttributionFactRepository } from "@chatbotx.io/database/repositories/advertising-attribution-fact"
import type { AdvertisingAttributionFactModel } from "@chatbotx.io/database/types"
import { factRetentionCutoff } from "./constants"
import { retractedPayload } from "./fact-payload"

/**
 * Stops counting a stored fact. Past retention the fact is deleted by the
 * cleanup, and a recount must not bring it back.
 */
export const retractStoredFact = async (
  tx: DatabaseClient,
  stored: AdvertisingAttributionFactModel | undefined,
): Promise<void> => {
  if (stored && stored.outcomeOccurredAt >= factRetentionCutoff()) {
    await advertisingAttributionFactRepository.upsert(
      retractedPayload(stored),
      stored,
      tx,
    )
  }
}
