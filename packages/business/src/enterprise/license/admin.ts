import type { z } from "zod"
import { isEnterprise, keys, LICENSE_REFRESH_URL_SUFFIX } from "../../keys"
import { logger } from "../../logger"
import { getInstallationId } from "./deployment-pool"
import {
  type DeploymentLimitRow,
  getDeploymentLimitRows,
  getDeploymentUsage,
  getLastLicenseRefresh,
  type LastRefresh,
} from "./deployment-usage"
import { LICENSE_PUBLIC_KEYS } from "./public-keys"
import { type LicenseRefreshOutcome, refreshLicense } from "./refresh"
import {
  type LicensePacksResponse,
  type LicenseTopUpSessionResponse,
  licensePacksResponseSchema,
  licenseRedeemResponseSchema,
  licenseTopUpSessionResponseSchema,
} from "./schema"
import {
  getLicenseStatus,
  isNewerLicense,
  type LicenseStatus,
  resolveAllowedTiers,
  storeLicenseTokenIfNewer,
  verifyLicenseToken,
} from "./service"
import { postLicenseVendor } from "./vendor-client"

export interface LicenseOverview {
  installationId: string | null
  lastRefresh: LastRefresh | null
  license: LicenseStatus
  limits: DeploymentLimitRow[]
  /** Whether the self-serve (online) actions apply: needs a refresh channel. */
  online: boolean
}

type PasteTokenResult =
  | { status: "stored"; expiresAt: string }
  | {
      status: "rejected"
      reason:
        | "invalid"
        | "different_license"
        | "not_newer"
        | "no_license_key"
        | "not_enterprise"
    }

/**
 * A failed vendor call. `vendor_error` is a non-OK vendor answer; `detail`
 * then carries the vendor's own error code (or `http_<status>`).
 */
type VendorCallFailure = {
  status: "failed"
  reason:
    | "no_license_key"
    | "not_online"
    | "request_failed"
    | "bad_body"
    | "vendor_error"
  detail?: string
}

type VendorCallResult<T> = { status: "ok"; data: T } | VendorCallFailure

/**
 * `https://host/api/licenses/refresh` → `https://host/api/licenses/<action>`.
 * `keys.ts` refuses a refresh URL that does not end in `/refresh`, so an
 * action is never posted to the refresh endpoint itself.
 */
const vendorEndpoint = (refreshUrl: string, action: string): string =>
  refreshUrl.replace(LICENSE_REFRESH_URL_SUFFIX, `/${action}`)

/**
 * Everything the platform-admin license page and its actions need. Platform
 * administration is exempt from the public-API rule; callers (server actions)
 * enforce the super-admin check.
 */
class LicenseAdminService {
  /**
   * Pass `limitRows` / `lastRefresh` when the caller already reads them for
   * this request.
   */
  async getOverview({
    limitRows,
    lastRefresh: readLastRefresh = getLastLicenseRefresh,
  }: {
    limitRows?: DeploymentLimitRow[]
    lastRefresh?: () => Promise<LastRefresh | null>
  } = {}): Promise<LicenseOverview> {
    const [license, limits, lastRefresh, installationId] = await Promise.all([
      getLicenseStatus(),
      limitRows ?? getDeploymentLimitRows(),
      readLastRefresh().catch((err) => {
        logger.error({ err }, "license: could not read the last refresh")
        return null
      }),
      getInstallationId().catch((err) => {
        logger.error({ err }, "license: could not read the installation id")
        return null
      }),
    ])
    return {
      license,
      limits,
      lastRefresh,
      installationId,
      online: license.delivery !== "offline" && keys().LICENSE_REFRESH_ENABLED,
    }
  }

  /** "Check for license update": runs the hourly refresh now. */
  checkForUpdate(): Promise<LicenseRefreshOutcome> {
    return refreshLicense()
  }

  /**
   * Offline delivery: store a token pasted by an admin. It must verify, belong
   * to the same `licenseId` as `LICENSE_KEY`, and be newer than what is in use,
   * so a stale or foreign token can never replace the live one.
   */
  async pasteToken(token: string): Promise<PasteTokenResult> {
    if (!isEnterprise()) {
      return { status: "rejected", reason: "not_enterprise" }
    }
    const envToken = keys().LICENSE_KEY?.trim()
    if (!envToken) {
      return { status: "rejected", reason: "no_license_key" }
    }

    return await this.storeVerifiedToken(token.trim(), envToken)
  }

  /**
   * Verifies `token`, requires the same `licenseId` as the `LICENSE_KEY`
   * anchor and a newer expiry than what is in use, then stores it. Shared by
   * the paste and redeem paths so neither can replace the live token with a
   * stale or foreign one.
   */
  private async storeVerifiedToken(
    token: string,
    envToken: string,
  ): Promise<PasteTokenResult> {
    const allowedTiers = resolveAllowedTiers()
    const [anchor, candidate, current] = await Promise.all([
      verifyLicenseToken(envToken, LICENSE_PUBLIC_KEYS, { allowedTiers }),
      verifyLicenseToken(token, LICENSE_PUBLIC_KEYS, { allowedTiers }),
      getLicenseStatus(),
    ])

    if (candidate.state !== "valid" || !candidate.expiresAt) {
      return { status: "rejected", reason: "invalid" }
    }
    if (!anchor.licenseId || candidate.licenseId !== anchor.licenseId) {
      return { status: "rejected", reason: "different_license" }
    }
    if (!isNewerLicense(candidate, current)) {
      return { status: "rejected", reason: "not_newer" }
    }

    const stored = await storeLicenseTokenIfNewer({
      candidate: {
        ...candidate,
        licenseId: anchor.licenseId,
        expiresAt: candidate.expiresAt,
      },
      token,
    })
    if (stored.status === "not_newer") {
      return { status: "rejected", reason: "not_newer" }
    }
    logger.info(
      { licenseId: candidate.licenseId, expiresAt: candidate.expiresAt },
      "license: stored a verified token",
    )
    return { status: "stored", expiresAt: candidate.expiresAt }
  }

  /**
   * Calls a vendor licensing endpoint, authorizing with the license key, and
   * parses its answer with `schema` (shared with the vendor).
   */
  private async callVendor<T>(
    action: string,
    body: Record<string, unknown>,
    schema: z.ZodType<T>,
  ): Promise<VendorCallResult<T>> {
    const { LICENSE_KEY, LICENSE_REFRESH_ENABLED, LICENSE_REFRESH_URL } = keys()
    if (!LICENSE_KEY?.trim()) {
      return { status: "failed", reason: "no_license_key" }
    }
    if (!(isEnterprise() && LICENSE_REFRESH_ENABLED)) {
      return { status: "failed", reason: "not_online" }
    }
    const sent = await postLicenseVendor(
      vendorEndpoint(LICENSE_REFRESH_URL, action),
      { token: LICENSE_KEY.trim(), ...body },
    )
    if (!sent.ok) {
      logger.error({ err: sent.err, action }, "license: vendor request failed")
      return { status: "failed", reason: "request_failed" }
    }
    const { response } = sent
    const json: unknown = await response.json().catch((err) => {
      logger.warn(
        { err, action, status: response.status },
        "license: could not parse the vendor response body",
      )
      return null
    })
    if (!response.ok) {
      const error =
        json && typeof json === "object" && "error" in json
          ? json.error
          : undefined
      const detail =
        typeof error === "string" ? error : `http_${response.status}`
      logger.error(
        { action, status: response.status, detail },
        "license: vendor returned a non-OK status",
      )
      return { status: "failed", reason: "vendor_error", detail }
    }
    const parsed = schema.safeParse(json)
    if (!parsed.success) {
      logger.error(
        { action, status: response.status, issues: parsed.error.issues },
        "license: vendor returned an unreadable body",
      )
      return { status: "failed", reason: "bad_body" }
    }
    return { status: "ok", data: parsed.data }
  }

  /** "Buy more": the capacity packs the vendor sells for this license. */
  async listPacks(): Promise<VendorCallResult<LicensePacksResponse>> {
    return await this.callVendor(
      "top-up-session",
      {},
      licensePacksResponseSchema,
    )
  }

  /** "Buy more": a hosted checkout URL for one pack (returns here afterwards). */
  async startTopUp(input: {
    packId: string
    returnUrl: string
  }): Promise<VendorCallResult<LicenseTopUpSessionResponse>> {
    return await this.callVendor(
      "top-up-session",
      input,
      licenseTopUpSessionResponseSchema,
    )
  }

  /**
   * "Redeem code": the vendor validates and applies it, answering with the
   * license's new token, which is stored like a refresh result.
   */
  async redeemCode(
    code: string,
  ): Promise<
    { status: "redeemed"; stored?: false; reason?: string } | VendorCallFailure
  > {
    const result = await this.callVendor(
      "redeem",
      { code: code.trim() },
      licenseRedeemResponseSchema,
    )
    if (result.status === "failed") {
      return result
    }
    if (!result.data.token) {
      return { status: "redeemed" }
    }
    // From here the vendor has used the code: whatever goes wrong storing the
    // new token must not read as a failed redeem, or the admin retries a spent
    // code. "Check for license update" fetches the token again.
    const envToken = keys().LICENSE_KEY?.trim()
    if (!envToken) {
      logger.warn("license: redeemed code, but there is no LICENSE_KEY anchor")
      return { status: "redeemed", stored: false, reason: "no_license_key" }
    }
    try {
      const stored = await this.storeVerifiedToken(
        result.data.token.trim(),
        envToken,
      )
      // A redeemed code may legitimately return the token already in use.
      if (stored.status === "rejected" && stored.reason !== "not_newer") {
        logger.warn(
          { reason: stored.reason },
          "license: redeemed code, but the returned token was not stored",
        )
        return { status: "redeemed", stored: false, reason: stored.reason }
      }
    } catch (err) {
      logger.error(
        { err },
        "license: redeemed code, but storing the returned token failed",
      )
      return { status: "redeemed", stored: false, reason: "store_failed" }
    }
    return { status: "redeemed" }
  }

  /** Offline true-up: the usage file handed to the vendor at renewal. */
  async exportUsage() {
    const [license, installationId, usage] = await Promise.all([
      getLicenseStatus(),
      getInstallationId(),
      getDeploymentUsage(),
    ])
    return {
      exportedAt: new Date().toISOString(),
      licenseId: license.licenseId,
      installationId,
      usage,
    }
  }
}

export const licenseAdminService = new LicenseAdminService()
