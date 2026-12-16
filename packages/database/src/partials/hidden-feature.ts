import { z } from "zod"

/**
 * Product features a white-label tenant can hide for its users
 * (`Tenant.hiddenFeatures`). Client-safe (no drizzle): `schema/tenant.ts` types
 * the column from it and the builder validates the admin forms with it.
 *
 * `ads` hides the whole Ads section; `ads.meta` / `ads.google` hide one ad
 * network inside it. A pure UI gate like `Tenant.hiddenChannels`: hiding never
 * stops an already-connected account (sync, CAPI, conversions keep running).
 */
export const hiddenFeatures = z.enum(["ads", "ads.meta", "ads.google"])
export type HiddenFeature = z.infer<typeof hiddenFeatures>
