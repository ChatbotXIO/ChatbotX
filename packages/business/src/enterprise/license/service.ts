import { licenseRepository } from "@chatbotx.io/database/repositories/license"
import { distributedLock } from "@chatbotx.io/redis"
import { decodeProtectedHeader, errors, importSPKI, jwtVerify } from "jose"
import { isCloud, isEnterprise, keys } from "../../keys"
import { logger } from "../../logger"
import { readAnchorLicenseId } from "./anchor"
import { LICENSE_ISSUER, LICENSE_PUBLIC_KEYS } from "./public-keys"
import {
  type LicenseDelivery,
  type LicenseFeature,
  type LicenseLimitPolicies,
  type LicenseLimits,
  type LicensePayload,
  licensePayloadSchema,
} from "./schema"
import { MS_PER_DAY } from "./time"

const LICENSE_ALGORITHM = "EdDSA"
const LICENSE_TOKEN_TYPE = "JWT"

/**
 * Days an expired license keeps its entitlements before the deployment falls
 * back to the community feature set. Deliberately a source constant and not an
 * env var: this is an MIT codebase, so an operator-tunable grace length would
 * be an unbounded free-enterprise switch.
 */
export const LICENSE_GRACE_PERIOD_DAYS = 14
const LICENSE_GRACE_PERIOD_MS = LICENSE_GRACE_PERIOD_DAYS * MS_PER_DAY

export type LicenseState = "valid" | "grace" | "expired" | "invalid" | "missing"

/** Whether a resolved state still unlocks enterprise features. */
export const isLicenseEntitled = (state: LicenseState): boolean =>
  state === "valid" || state === "grace"

export interface LicenseStatus {
  customerName: string | null
  daysRemaining: number | null
  delivery: LicenseDelivery | null
  error: string | null
  expiresAt: string | null
  features: LicenseFeature[]
  /** `exp` + the grace period; `null` when no signed claims were readable. */
  graceEndsAt: string | null
  issuedAt: string | null
  keyId: string | null
  /**
   * Contract end. `null` means a lifetime license (the claim was signed as
   * `null`); falls back to `expiresAt` only when the token omits the claim.
   */
  licenseEndsAt: string | null
  licenseId: string | null
  limitPolicies: LicenseLimitPolicies | null
  limits: LicenseLimits | null
  /** The plan (license tier) name, when the token carries it. */
  planName: string | null
  state: LicenseState
  tier: LicensePayload["tier"] | null
}

export type LicenseKeyMap = Record<string, string>

export interface VerifyLicenseOptions {
  allowedTiers?: readonly LicensePayload["tier"][]
  currentDate?: Date
}

/** How long a resolved status is reused before the DB is re-read. */
const LICENSE_CACHE_TTL_MS = 60_000

let cached: { status: LicenseStatus; readAt: number } | undefined
let inFlight: Promise<LicenseStatus> | undefined
let generation = 0

const toIsoDate = (seconds: number): string =>
  new Date(seconds * 1000).toISOString()

const calculateDaysRemaining = (expiresAt: number, currentDate: Date): number =>
  Math.ceil((expiresAt * 1000 - currentDate.getTime()) / MS_PER_DAY)

const errorMessage = (error: unknown): string => {
  if (typeof error === "string") {
    return error
  }

  if (error instanceof Error) {
    return error.message
  }

  return "Unknown license verification error"
}

const missingStatus = (): LicenseStatus => ({
  state: "missing",
  licenseId: null,
  customerName: null,
  tier: null,
  planName: null,
  features: [],
  limits: null,
  limitPolicies: null,
  licenseEndsAt: null,
  delivery: null,
  issuedAt: null,
  expiresAt: null,
  daysRemaining: null,
  graceEndsAt: null,
  keyId: null,
  error: "LICENSE_KEY is not configured",
})

const invalidStatus = (
  error: unknown,
  keyId: string | null = null,
): LicenseStatus => ({
  state: "invalid",
  licenseId: null,
  customerName: null,
  tier: null,
  planName: null,
  features: [],
  limits: null,
  limitPolicies: null,
  licenseEndsAt: null,
  delivery: null,
  issuedAt: null,
  expiresAt: null,
  daysRemaining: null,
  graceEndsAt: null,
  keyId,
  error: errorMessage(error),
})

const statusFromPayload = ({
  state,
  payload,
  keyId,
  currentDate,
  allowedTiers,
  error = null,
}: {
  state: "valid" | "expired"
  payload: unknown
  keyId: string
  currentDate: Date
  allowedTiers?: readonly LicensePayload["tier"][]
  error?: string | null
}): LicenseStatus => {
  const parsed = licensePayloadSchema.parse(payload)

  if (allowedTiers && !allowedTiers.includes(parsed.tier)) {
    return invalidStatus(
      `License tier "${parsed.tier}" cannot be used with this edition`,
      keyId,
    )
  }

  const graceEndsAtMs = parsed.exp * 1000 + LICENSE_GRACE_PERIOD_MS
  const inGrace = state === "expired" && currentDate.getTime() < graceEndsAtMs

  return {
    state: inGrace ? "grace" : state,
    licenseId: parsed.licenseId,
    customerName: parsed.customerName,
    tier: parsed.tier,
    planName: parsed.planName ?? null,
    features: parsed.features,
    limits: parsed.limits,
    limitPolicies: parsed.limitPolicies ?? null,
    licenseEndsAt:
      parsed.licenseEndsAt === undefined
        ? toIsoDate(parsed.exp)
        : parsed.licenseEndsAt,
    delivery: parsed.delivery ?? null,
    issuedAt: toIsoDate(parsed.iat),
    expiresAt: toIsoDate(parsed.exp),
    daysRemaining: calculateDaysRemaining(parsed.exp, currentDate),
    graceEndsAt: new Date(graceEndsAtMs).toISOString(),
    keyId,
    error,
  }
}

export const verifyLicenseToken = async (
  token: string,
  keyMap: LicenseKeyMap = LICENSE_PUBLIC_KEYS,
  options: VerifyLicenseOptions = {},
): Promise<LicenseStatus> => {
  const currentDate = options.currentDate ?? new Date()
  let keyId: string | null = null

  try {
    const header = decodeProtectedHeader(token)
    keyId = typeof header.kid === "string" ? header.kid : null

    if (header.alg !== LICENSE_ALGORITHM) {
      return invalidStatus("License token must use EdDSA", keyId)
    }

    if (!keyId) {
      return invalidStatus("License token is missing a key id", null)
    }

    const publicKey = keyMap[keyId]
    if (!publicKey) {
      return invalidStatus(`Unknown license key id: ${keyId}`, keyId)
    }

    const verificationKey = await importSPKI(publicKey, LICENSE_ALGORITHM)
    const { payload } = await jwtVerify(token, verificationKey, {
      algorithms: [LICENSE_ALGORITHM],
      currentDate,
      issuer: LICENSE_ISSUER,
      requiredClaims: ["sub", "iat", "exp"],
      typ: LICENSE_TOKEN_TYPE,
    })

    return statusFromPayload({
      state: "valid",
      payload,
      keyId,
      currentDate,
      allowedTiers: options.allowedTiers,
    })
  } catch (error) {
    if (error instanceof errors.JWTExpired && keyId) {
      try {
        return statusFromPayload({
          state: "expired",
          payload: error.payload,
          keyId,
          currentDate,
          allowedTiers: options.allowedTiers,
          error: error.message,
        })
      } catch (parseError) {
        return invalidStatus(parseError, keyId)
      }
    }

    return invalidStatus(error, keyId)
  }
}

export const resolveAllowedTiers = ():
  | readonly LicensePayload["tier"][]
  | undefined => {
  if (isCloud()) {
    return ["cloud"]
  }

  if (isEnterprise()) {
    return ["enterprise"]
  }
}

const LICENSE_STATE_RANK: Record<LicenseState, number> = {
  valid: 3,
  grace: 2,
  expired: 1,
  invalid: 0,
  missing: 0,
}

export const isNewerLicense = (
  candidate: LicenseStatus,
  current: LicenseStatus,
): boolean => {
  const candidateRank = LICENSE_STATE_RANK[candidate.state]
  const currentRank = LICENSE_STATE_RANK[current.state]
  if (candidateRank !== currentRank) {
    return candidateRank > currentRank
  }

  const candidateIssuedAt = Date.parse(candidate.issuedAt ?? "")
  const currentIssuedAt = Date.parse(current.issuedAt ?? "")
  if (candidateIssuedAt !== currentIssuedAt) {
    return candidateIssuedAt > currentIssuedAt
  }

  return (
    Date.parse(candidate.expiresAt ?? "") > Date.parse(current.expiresAt ?? "")
  )
}

type StoredTokenRead =
  | { ok: true; token: string | undefined }
  | { ok: false; error: unknown }

const readStoredToken = async (licenseId: string): Promise<StoredTokenRead> => {
  try {
    return {
      ok: true,
      token: await licenseRepository.findTokenByLicenseId(licenseId),
    }
  } catch (error) {
    return { ok: false, error }
  }
}

interface ResolvedLicense {
  /** `false` when the next read must resolve again. */
  cacheable: boolean
  /**
   * The stored token could not be read: the resolved status may be worse than
   * the stored one, so it must not replace a cached status.
   */
  readFailed?: boolean
  status: LicenseStatus
}

/**
 * The token that identifies this deployment to the vendor: `LICENSE_KEY` when
 * set, else (enterprise only) the stored token of the license activated with a
 * code. Throws when the database cannot be read.
 */
export const resolveAnchorToken = async (): Promise<string | undefined> => {
  const envToken = keys().LICENSE_KEY?.trim()
  if (envToken) {
    return envToken
  }
  if (!isEnterprise()) {
    return
  }
  const licenseId = await readAnchorLicenseId()
  return licenseId
    ? await licenseRepository.findTokenByLicenseId(licenseId)
    : undefined
}

/** Without `LICENSE_KEY` the anchor's stored token is the only token. */
const resolveActivatedLicense = async (): Promise<ResolvedLicense> => {
  let licenseId: string | undefined
  let token: string | undefined
  try {
    licenseId = isEnterprise() ? await readAnchorLicenseId() : undefined
    token = licenseId
      ? await licenseRepository.findTokenByLicenseId(licenseId)
      : undefined
  } catch (error) {
    // Same rule as below: a database outage must not be cached as "no license".
    logger.error(
      { err: error },
      "license: could not read the activated license",
    )
    return { status: missingStatus(), cacheable: false, readFailed: true }
  }
  if (!licenseId) {
    return { status: missingStatus(), cacheable: true }
  }
  if (!token) {
    logger.error(
      { licenseId },
      "license: this deployment is activated but has no stored token",
    )
    return {
      status: invalidStatus("The activated license has no stored token"),
      cacheable: false,
    }
  }
  const status = await verifyLicenseToken(token, LICENSE_PUBLIC_KEYS, {
    allowedTiers: resolveAllowedTiers(),
  })
  return { status, cacheable: true }
}

const resolveLicense = async (): Promise<ResolvedLicense> => {
  const envToken = keys().LICENSE_KEY?.trim()
  if (!envToken) {
    return resolveActivatedLicense()
  }

  const allowedTiers = resolveAllowedTiers()
  const envStatus = await verifyLicenseToken(envToken, LICENSE_PUBLIC_KEYS, {
    allowedTiers,
  })
  if (!envStatus.licenseId) {
    return { status: envStatus, cacheable: true }
  }

  const stored = await readStoredToken(envStatus.licenseId)
  if (!stored.ok) {
    // A fresh deployment reaches this before migrations run, and the DB can be
    // down at boot. Neither may take enterprise features offline, so the env
    // status is served uncached and a previously cached status is kept.
    logger.error(
      { err: stored.error, licenseId: envStatus.licenseId },
      "license: could not read the stored license token",
    )
    return { status: envStatus, cacheable: false, readFailed: true }
  }
  const storedToken = stored.token
  if (!storedToken) {
    return { status: envStatus, cacheable: true }
  }

  const storedStatus = await verifyLicenseToken(
    storedToken,
    LICENSE_PUBLIC_KEYS,
    { allowedTiers },
  )
  if (
    storedStatus.state === "invalid" ||
    storedStatus.licenseId !== envStatus.licenseId
  ) {
    logger.warn(
      {
        err: storedStatus.error,
        licenseId: envStatus.licenseId,
        state: storedStatus.state,
      },
      "license: ignoring an unusable stored license token",
    )
    return { status: envStatus, cacheable: true }
  }

  return {
    status: isNewerLicense(storedStatus, envStatus) ? storedStatus : envStatus,
    cacheable: true,
  }
}

export const loadLicense = (): Promise<LicenseStatus> => {
  if (cached && Date.now() - cached.readAt < LICENSE_CACHE_TTL_MS) {
    return Promise.resolve(cached.status)
  }

  if (inFlight) {
    return inFlight
  }

  const cacheGeneration = generation
  let pending: Promise<LicenseStatus>
  pending = resolveLicense()
    .then(({ status, cacheable, readFailed }) => {
      if (generation !== cacheGeneration) {
        return status
      }
      if (readFailed) {
        // Keep serving the last good status; the next call retries the read.
        return cached?.status ?? status
      }
      if (!cacheable) {
        return status
      }
      cached = { status, readAt: Date.now() }
      return status
    })
    .finally(() => {
      if (inFlight === pending) {
        inFlight = undefined
      }
    })
  inFlight = pending

  return pending
}

/** Drop the TTL cache so the next read re-resolves immediately. */
export const invalidateLicenseCache = (): void => {
  generation += 1
  cached = undefined
  inFlight = undefined
}

export const getLicense = loadLicense

const LICENSE_STORE_LOCK_KEY = "license:store"
const LICENSE_STORE_LOCK_SECONDS = 30

export type StoreLicenseTokenResult =
  | { status: "stored" }
  | { status: "not_newer"; current: LicenseStatus }

/**
 * Stores a verified `candidate` token only when it is newer than the token in
 * use. The refresh cron and the admin paste / redeem paths each compare
 * against a 60 s process cache, so the decision is made again here, under one
 * lock, against a fresh read of the stored token: a slow writer can never
 * overwrite a newer token with an older one. Throws when the stored token
 * cannot be read, since nothing can then be compared.
 */
export const storeLicenseTokenIfNewer = (input: {
  candidate: LicenseStatus & { expiresAt: string; licenseId: string }
  token: string
}): Promise<StoreLicenseTokenResult> =>
  distributedLock.runExclusive({
    key: LICENSE_STORE_LOCK_KEY,
    timeoutInSeconds: LICENSE_STORE_LOCK_SECONDS,
    fn: async (): Promise<StoreLicenseTokenResult> => {
      const { status: current, readFailed } = await resolveLicense()
      if (readFailed) {
        throw new Error("license: could not read the stored license token")
      }
      if (!isNewerLicense(input.candidate, current)) {
        return { status: "not_newer", current }
      }
      await licenseRepository.upsert({
        licenseId: input.candidate.licenseId,
        token: input.token,
        expiresAt: new Date(input.candidate.expiresAt),
      })
      invalidateLicenseCache()
      return { status: "stored" }
    },
  })

export const getLicenseStatus = loadLicense
