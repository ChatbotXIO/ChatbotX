import { z } from "zod"

/**
 * Product features a white-label tenant can hide for its users
 * (`Tenant.hiddenFeatures`). Client-safe (no drizzle): `schema/tenant.ts` types
 * the column from it and the builder validates the admin forms with it.
 *
 * `ads` hides the whole Ads section; `ads.meta` / `ads.google` / `ads.tiktok`
 * hide one ad network inside it. A UI gate like `Tenant.hiddenChannels`:
 * hiding never stops an already-connected account (sync, CAPI, conversions
 * keep running, and its connection stays manageable); only a NEW connection of
 * a hidden network is refused, on the server.
 */
export const hiddenFeatures = z.enum([
  "ads",
  "ads.meta",
  "ads.google",
  "ads.tiktok",
])
export type HiddenFeature = z.infer<typeof hiddenFeatures>
