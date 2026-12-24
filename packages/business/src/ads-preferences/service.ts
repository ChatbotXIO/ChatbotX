import {
  adsOverviewCardsSchema,
  adsViewColumnsSchema,
} from "@chatbotx.io/database/partials"
import {
  adsViewPreferenceRepository,
  type StoredAdsViewPreference,
} from "@chatbotx.io/database/repositories/ads-view-preference"
import type { z } from "zod"
import type {
  adsViewPreferencesSchema,
  updateAdsViewPreferencesSchema,
} from "./schema"

export type AdsViewPreferences = z.infer<typeof adsViewPreferencesSchema>
export type UpdateAdsViewPreferences = z.infer<
  typeof updateAdsViewPreferencesSchema
>

type AdsViewPreferenceKey = { workspaceId: string; userId: string }

/** A part that is unset or no longer parses (old version, other shape) is null. */
function toPreferences(
  stored: StoredAdsViewPreference | null,
): AdsViewPreferences {
  return {
    columns: adsViewColumnsSchema.safeParse(stored?.columns).data ?? null,
    overviewCards:
      adsOverviewCardsSchema.safeParse(stored?.overviewCards).data ?? null,
  }
}

/**
 * One user's Ads view in one workspace. `userId` is the signed-in user from the
 * session (never input), so nobody, support access included, reads or writes
 * another user's view.
 */
class AdsViewPreferenceService {
  async get(key: AdsViewPreferenceKey): Promise<AdsViewPreferences> {
    return toPreferences(await adsViewPreferenceRepository.find(key))
  }

  async update(
    key: AdsViewPreferenceKey,
    input: UpdateAdsViewPreferences,
  ): Promise<AdsViewPreferences> {
    return toPreferences(
      await adsViewPreferenceRepository.upsert({ ...key, ...input }),
    )
  }
}

export const adsViewPreferenceService = new AdsViewPreferenceService()
