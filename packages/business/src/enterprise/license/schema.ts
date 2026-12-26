import { z } from "zod"

export const LICENSE_FEATURES = [
  "sso",
  "customBranding",
  "customDomain",
  "auditLog",
  "prioritySupport",
  "billing",
] as const

const licenseFeatureSchema = z.enum(LICENSE_FEATURES)

const isKnownFeature = (value: unknown): boolean =>
  (LICENSE_FEATURES as readonly unknown[]).includes(value)

/**
 * Forward compatibility: a token signed by a newer vendor may carry a feature
 * this build does not know. Drop it instead of failing the whole license, so
 * older deployments keep verifying (they simply do not gain the new feature).
 */
const tolerantFeatures = z.preprocess(
  (value) => (Array.isArray(value) ? value.filter(isKnownFeature) : value),
  z.array(licenseFeatureSchema),
)

const optionalLimit = () => z.number().int().positive().nullable().optional()

export const licenseLimitsSchema = z.object({
  maxWorkspaces: z.number().int().positive().nullable(),
  maxSeats: z.number().int().positive().nullable(),
  maxChannels: z.number().int().positive().nullable(),
  /** Absent or `null` = unlimited. Optional so older tokens still verify. */
  maxMonthlyActiveContacts: optionalLimit(),
  maxBotMessages: optionalLimit(),
  maxMonthlyBotMessages: optionalLimit(),
})

export const LICENSE_LIMIT_KEYS = [
  "maxWorkspaces",
  "maxChannels",
  "maxSeats",
  "maxMonthlyActiveContacts",
  "maxBotMessages",
  "maxMonthlyBotMessages",
] as const

const licenseLimitKeySchema = z.enum(LICENSE_LIMIT_KEYS)

const licenseLimitPolicySchema = z
  .object({
    warnAtPercent: z.number().finite().positive().max(100),
    hardAtPercent: z.number().finite().min(100).max(200),
  })
  .refine((policy) => policy.warnAtPercent <= policy.hardAtPercent, {
    message: "warnAtPercent must not exceed hardAtPercent",
  })

const isKnownLimitKey = (value: string): boolean =>
  (LICENSE_LIMIT_KEYS as readonly string[]).includes(value)

/**
 * Unknown limit keys (from a newer vendor) and invalid policies are dropped
 * one entry at a time, never fatal: a dropped policy falls back to its
 * default, and the rest of the license still verifies.
 */
export const licenseLimitPoliciesSchema = z.preprocess(
  (value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).filter(
            ([key, policy]) =>
              isKnownLimitKey(key) &&
              licenseLimitPolicySchema.safeParse(policy).success,
          ),
        )
      : value,
  z.partialRecord(licenseLimitKeySchema, licenseLimitPolicySchema),
)

const licenseDeliverySchema = z.enum(["online", "offline"])

export const licensePayloadSchema = z.object({
  sub: z.string().min(1),
  iss: z.string().min(1),
  iat: z.number().int().positive(),
  exp: z.number().int().positive(),
  nbf: z.number().int().positive().optional(),
  customerName: z.string().min(1),
  tier: z.enum(["enterprise", "cloud"]),
  /** Name of the plan (license tier) the license sits on; absent on older tokens. */
  planName: z.string().min(1).optional().catch(undefined),
  features: tolerantFeatures,
  limits: licenseLimitsSchema,
  licenseId: z.string().min(1),
  /** A malformed policy map is ignored (defaults apply), not fatal. */
  limitPolicies: licenseLimitPoliciesSchema.optional().catch(undefined),
  /** Contract end (ISO date); `exp` is only the token lifetime. */
  licenseEndsAt: z.iso.datetime().nullable().optional(),
  /** An unknown delivery mode (newer vendor) reads as absent, not fatal. */
  delivery: licenseDeliverySchema.optional().catch(undefined),
})

export type LicenseFeature = z.infer<typeof licenseFeatureSchema>
export type LicenseLimits = z.infer<typeof licenseLimitsSchema>
export type LicensePayload = z.infer<typeof licensePayloadSchema>
export type LicenseLimitKey = (typeof LICENSE_LIMIT_KEYS)[number]
type LicenseLimitPolicy = z.infer<typeof licenseLimitPolicySchema>
export type LicenseLimitPolicies = z.infer<typeof licenseLimitPoliciesSchema>
export type LicenseDelivery = z.infer<typeof licenseDeliverySchema>

export type LicenseQuotaMetric =
  | "workspaces"
  | "channels"
  | "teamMembers"
  | "mac"
  | "botMessages"
  | "monthlyBotMessages"

export const LICENSE_LIMIT_TO_QUOTA_METRIC: Record<
  LicenseLimitKey,
  LicenseQuotaMetric
> = {
  maxWorkspaces: "workspaces",
  maxChannels: "channels",
  maxSeats: "teamMembers",
  maxMonthlyActiveContacts: "mac",
  maxBotMessages: "botMessages",
  maxMonthlyBotMessages: "monthlyBotMessages",
}

/** Resource metrics are hard at 100 %; usage metrics warn at 80 %, block at 110 %. */
const DEFAULT_LIMIT_POLICIES: Record<LicenseLimitKey, LicenseLimitPolicy> = {
  maxWorkspaces: { warnAtPercent: 100, hardAtPercent: 100 },
  maxChannels: { warnAtPercent: 100, hardAtPercent: 100 },
  maxSeats: { warnAtPercent: 100, hardAtPercent: 100 },
  maxMonthlyActiveContacts: { warnAtPercent: 80, hardAtPercent: 110 },
  maxBotMessages: { warnAtPercent: 80, hardAtPercent: 110 },
  maxMonthlyBotMessages: { warnAtPercent: 80, hardAtPercent: 110 },
}

interface ResolvedLicenseLimit {
  /** Value the gate enforces (base limit at `hardAtPercent`, rounded up). */
  hardCeiling: number
  /** Displayed limit. */
  limit: number
  /** Usage at which a warning is emitted (rounded up). */
  warnAt: number
}

/** `null` = unlimited (absent key, `null`, or no license). */
const resolveLicenseLimit = (
  license: {
    limits: Partial<Record<LicenseLimitKey, number | null | undefined>> | null
    limitPolicies?: LicenseLimitPolicies | null
  },
  key: LicenseLimitKey,
): ResolvedLicenseLimit | null => {
  const limit = license.limits?.[key]
  if (limit === null || limit === undefined) {
    return null
  }

  const policy = license.limitPolicies?.[key] ?? DEFAULT_LIMIT_POLICIES[key]
  return {
    limit,
    hardCeiling: Math.ceil((limit * policy.hardAtPercent) / 100),
    warnAt: Math.ceil((limit * policy.warnAtPercent) / 100),
  }
}

type LicenseLimitSource = Parameters<typeof resolveLicenseLimit>[0]

/**
 * Every license limit resolved against its quota metric, in
 * {@link LICENSE_LIMIT_KEYS} order; `resolved` is `null` when unlimited.
 */
export const resolveLicenseLimitsByMetric = (
  license: LicenseLimitSource,
): {
  key: LicenseLimitKey
  metric: LicenseQuotaMetric
  resolved: ResolvedLicenseLimit | null
}[] =>
  LICENSE_LIMIT_KEYS.map((key) => ({
    key,
    metric: LICENSE_LIMIT_TO_QUOTA_METRIC[key],
    resolved: resolveLicenseLimit(license, key),
  }))

/**
 * How many UTC months of reported usage a deployment sends with each refresh
 * (the current month included). The vendor accepts reports this old and its
 * admin shows them, so all three read this one value.
 */
export const REPORTED_PERIOD_MONTHS = 13

/**
 * One capacity pack as the vendor's `top-up-session` endpoint lists it. The
 * vendor builds its response with this type; the deployment parses it with
 * the schema, so the two cannot drift apart silently.
 */
const licensePackSchema = z.object({
  currency: z.string().nullable(),
  description: z.string().nullable(),
  durationKind: z.string(),
  id: z.string(),
  limitKey: z.string(),
  name: z.string(),
  /** Ready-made label; absent on older vendor servers. */
  paymentMethod: z.string().nullable().optional(),
  quantity: z.number().int(),
  unitAmountCents: z.number().int().nullable(),
})
export type LicensePack = z.infer<typeof licensePackSchema>

/** `top-up-session` without a pack: the packs this license can still take. */
export const licensePacksResponseSchema = z.object({
  packs: z.array(licensePackSchema),
})
export type LicensePacksResponse = z.infer<typeof licensePacksResponseSchema>

/** `top-up-session` with a pack: the hosted checkout to send the admin to. */
export const licenseTopUpSessionResponseSchema = z.object({ url: z.url() })
export type LicenseTopUpSessionResponse = z.infer<
  typeof licenseTopUpSessionResponseSchema
>

/** `redeem`: the chain's new token (`null` when nothing changed). */
export const licenseRedeemResponseSchema = z.object({
  token: z.string().nullable(),
  alreadyRedeemed: z.boolean().optional(),
})
export type LicenseRedeemResponse = z.infer<typeof licenseRedeemResponseSchema>

/** Most codes one activation may carry. */
export const LICENSE_ACTIVATE_MAX_CODES = 20

export const activationCodeSchema = z.string().trim().min(4).max(128)

/**
 * `activate`: a deployment without a license trades tier redemption codes for
 * one. `installationId` makes a retry answer the same license. `codes` (1 to
 * 20, unique after trimming and lower-casing) is the field; a legacy single
 * `code`, still sent by older deployments, is read as `codes: [code]`.
 */
export const licenseActivateRequestSchema = z
  .object({
    codes: z
      .array(activationCodeSchema)
      .min(1)
      .max(LICENSE_ACTIVATE_MAX_CODES)
      .optional(),
    code: activationCodeSchema.optional(),
    installationId: z.uuid(),
    customerEmail: z.email().max(320),
    customerName: z.string().trim().min(1).max(200),
  })
  .refine((value) => value.codes !== undefined || value.code !== undefined, {
    message: "codes is required",
    path: ["codes"],
  })
  .transform(({ code, codes, ...rest }) => ({
    ...rest,
    codes: codes ?? (code === undefined ? [] : [code]),
  }))
  .refine(
    (value) =>
      new Set(value.codes.map((c) => c.toLowerCase())).size ===
      value.codes.length,
    { message: "codes must be unique", path: ["codes"] },
  )
export type LicenseActivateRequest = z.output<
  typeof licenseActivateRequestSchema
>

export const licenseActivateResponseSchema = z.object({
  token: z.string().min(1),
  licenseId: z.string().min(1),
  alreadyActivated: z.boolean(),
})
export type LicenseActivateResponse = z.infer<
  typeof licenseActivateResponseSchema
>

const activateRefusalFailureSchema = z.object({
  code: z.string(),
  reason: z.string(),
})

/**
 * The batch detail an `activate` refusal may carry: the failing codes, and for
 * a first license the minimum and how many valid codes were sent. Anything
 * malformed is dropped.
 */
export const licenseActivateRefusalSchema = z.object({
  failures: z
    .array(activateRefusalFailureSchema.nullable().catch(null))
    .transform((items) => items.filter((item) => item !== null))
    .optional()
    .catch(undefined),
  /** With `below_minimum_tier`: codes submitted that were valid. */
  have: z.number().optional().catch(undefined),
  /** With `below_minimum_tier`: codes a first license needs. */
  minimum: z.number().optional().catch(undefined),
})
export type LicenseActivateRefusal = z.infer<
  typeof licenseActivateRefusalSchema
>
