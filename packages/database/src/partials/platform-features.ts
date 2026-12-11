import { z } from "zod"

/**
 * Platform-wide switches for features that need a provider's approval before
 * they may run (a partner programme, an app permission). Stored on the root
 * tenant's `Tenant.platformFeatures`; only a super admin changes them. A
 * missing key is off, so a new switch ships disabled.
 */
export const platformFeatureKeys = [
  "tiktokOrderEvents",
  "zaloZnsOrders",
] as const

export type PlatformFeatureKey = (typeof platformFeatureKeys)[number]

export const platformFeaturesSchema = z.object({
  tiktokOrderEvents: z.boolean().optional(),
  zaloZnsOrders: z.boolean().optional(),
})

export type PlatformFeatures = z.infer<typeof platformFeaturesSchema>

export type PlatformFeatureFlags = Record<PlatformFeatureKey, boolean>

/** Every switch resolved to a boolean: a missing or unknown value is off. */
export function resolvePlatformFeatureFlags(
  features: PlatformFeatures | null | undefined,
): PlatformFeatureFlags {
  return {
    tiktokOrderEvents: features?.tiktokOrderEvents === true,
    zaloZnsOrders: features?.zaloZnsOrders === true,
  }
}
