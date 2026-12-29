import type { DatabaseClient } from "@chatbotx.io/database/client"
import { db } from "@chatbotx.io/database/client"
import type { AdsLeadCapabilities } from "@chatbotx.io/database/partials"
import { adsLeadRolloutRepository } from "@chatbotx.io/database/repositories/ads-lead"
import { logger } from "../logger"
import { adsLeadException } from "./errors"
import {
  ADS_LEAD_FEATURES_FLOOR,
  ADS_LEAD_GOOGLE_FLOOR,
  ADS_LEAD_PROTOCOL,
  ADS_LEAD_SIGNALS_FLOOR,
  ADS_LEAD_TEST_LEAD_FLOOR,
} from "./protocol"

/**
 * Whether this build may use a capability: the rollout row is read `FOR SHARE` in the caller's
 * transaction, so a floor that rises later waits for this transaction and one that rose earlier
 * is seen. A refusal aborts the whole transaction (a contact deletion, an erasure, an export
 * cleanup) rather than letting an older build change lead data it cannot account for.
 */
export const assertLeadCapability = async (
  tx: DatabaseClient,
  capability: keyof AdsLeadCapabilities,
): Promise<void> => {
  const row = await adsLeadRolloutRepository.readForShare(tx)
  if (row && row.capabilities[capability] > ADS_LEAD_PROTOCOL) {
    logger.error(
      {
        capability,
        floor: row.capabilities[capability],
        protocol: ADS_LEAD_PROTOCOL,
      },
      "ads lead capability refused: this build is older than the floor",
    )
    throw adsLeadException("capabilityRefused")
  }
}

/**
 * Raises the floors the features release needs (processing and maintenance at protocol 3) in
 * its own transaction, before the first export, retention redaction or conversation lead is
 * written: the exclusive lock on the rollout row is taken first, never after another lock, and
 * an older process then refuses to process or erase. A cheap read when the floors already stand.
 */
export const ensureLeadFeaturesFloor = async (): Promise<void> => {
  await db.transaction((tx) =>
    adsLeadRolloutRepository.advanceCapabilities(tx, ADS_LEAD_FEATURES_FLOOR),
  )
}

/** Raises the floors before the first Google lead receipt is stored (same rules as `ensureLeadFeaturesFloor`). */
export const ensureGoogleLeadFloor = async (): Promise<void> => {
  await db.transaction((tx) =>
    adsLeadRolloutRepository.advanceCapabilities(tx, ADS_LEAD_GOOGLE_FLOOR),
  )
}

/** Raises the floors before the first test lead is created, so no older worker processes one as a real lead (same rules as `ensureLeadFeaturesFloor`). */
export const ensureTestLeadFloor = async (): Promise<void> => {
  await db.transaction((tx) =>
    adsLeadRolloutRepository.advanceCapabilities(tx, ADS_LEAD_TEST_LEAD_FLOOR),
  )
}

/** Raises the floors before the first ad account is set up to report lead stages, so no older process changes a status or erases a lead without the signal (same rules as `ensureLeadFeaturesFloor`). */
export const ensureLeadSignalsFloor = async (): Promise<void> => {
  await db.transaction((tx) =>
    adsLeadRolloutRepository.advanceCapabilities(tx, ADS_LEAD_SIGNALS_FLOOR),
  )
}
