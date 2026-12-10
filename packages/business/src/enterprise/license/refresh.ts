import { licenseRepository } from "@chatbotx.io/database/repositories/license"
import { z } from "zod"
import { isCloud, isEnterprise, keys } from "../../keys"
import { logger } from "../../logger"
import { getInstallationId } from "./deployment-pool"
import { getDeploymentUsage, recordLicenseRefresh } from "./deployment-usage"
import { LICENSE_PUBLIC_KEYS } from "./public-keys"
import type { LicenseState } from "./service"
import {
  getLicenseStatus,
  invalidateLicenseCache,
  isNewerLicense,
  resolveAllowedTiers,
  verifyLicenseToken,
} from "./service"

/** The vendor server is remote; never let a hung request wedge the cron. */
const REFRESH_TIMEOUT_MS = 10_000

const refreshResponseSchema = z.object({ token: z.string().min(1) })

export type LicenseRefreshOutcome =
  | {
      status: "skipped"
      reason: "community" | "disabled" | LicenseState
    }
  | {
      status: "failed"
      reason:
        | "requestFailed"
        | `http_${number}`
        | "badBody"
        | "rejectedToken"
        | "superseded"
    }
  | {
      status: "refreshed" | "unchanged"
      expiresAt: string
    }

/** Remembers the outcome for the admin page; never lets bookkeeping fail a refresh. */
const withRecordedOutcome = async (
  run: () => Promise<LicenseRefreshOutcome>,
): Promise<LicenseRefreshOutcome> => {
  const outcome = await run()
  if (isEnterprise() && outcome.status !== "skipped") {
    const label =
      outcome.status === "failed"
        ? `failed:${outcome.reason}`
        : outcome.status
    await recordLicenseRefresh(label).catch((err) => {
      logger.warn({ err }, "license: could not record the refresh outcome")
    })
  }
  return outcome
}

/**
 * Identity + usage the vendor needs for true-up. Enterprise only, and best
 * effort: a failure here must not stop the token from being refreshed.
 */
const buildTelemetry = async (): Promise<{
  installationId?: string
  usage?: Awaited<ReturnType<typeof getDeploymentUsage>>
}> => {
  if (!isEnterprise()) {
    return {}
  }
  try {
    const [installationId, usage] = await Promise.all([
      getInstallationId(),
      getDeploymentUsage(),
    ])
    return { installationId, ...(usage ? { usage } : {}) }
  } catch (err) {
    logger.warn({ err }, "license: could not collect refresh telemetry")
    return {}
  }
}

/** 410 `superseded`: the chain was replaced, so the operator must paste the new key. */
const failureReason = (
  status: number,
  error: unknown,
): "superseded" | `http_${number}` =>
  status === 410 && error === "superseded" ? "superseded" : `http_${status}`

export const refreshLicense = (): Promise<LicenseRefreshOutcome> =>
  withRecordedOutcome(performRefresh)

const performRefresh = async (): Promise<LicenseRefreshOutcome> => {
  if (!(isEnterprise() || isCloud())) {
    return { status: "skipped", reason: "community" }
  }

  const {
    LICENSE_KEY,
    LICENSE_REFRESH_ENABLED,
    LICENSE_REFRESH_URL,
    NEXT_PUBLIC_EDITION,
  } = keys()
  if (!LICENSE_REFRESH_ENABLED) {
    return { status: "skipped", reason: "disabled" }
  }

  const current = await getLicenseStatus()
  if (!(current.licenseId && LICENSE_KEY)) {
    return { status: "skipped", reason: current.state }
  }

  if (current.state === "grace") {
    logger.warn(
      {
        licenseId: current.licenseId,
        expiresAt: current.expiresAt,
        graceEndsAt: current.graceEndsAt,
      },
      "license: expired and running on its grace window; enterprise features stop at graceEndsAt unless a renewal arrives",
    )
  } else if (current.state === "expired") {
    logger.warn(
      { licenseId: current.licenseId, expiresAt: current.expiresAt },
      "license: grace window elapsed; enterprise features are disabled until a renewal is issued",
    )
  }

  const telemetry = await buildTelemetry()

  let response: Response
  try {
    response = await fetch(LICENSE_REFRESH_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        token: LICENSE_KEY.trim(),
        licenseId: current.licenseId,
        edition: NEXT_PUBLIC_EDITION,
        ...telemetry,
      }),
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    })
  } catch (err) {
    logger.error(
      { err, licenseId: current.licenseId },
      "license: refresh request failed",
    )
    return { status: "failed", reason: "requestFailed" }
  }

  if (!response.ok) {
    logger.error(
      { licenseId: current.licenseId, status: response.status },
      "license: refresh returned a non-OK status",
    )
    // Only 410 carries a reason worth reading (`{ error: "superseded" }`).
    let error: unknown
    if (response.status === 410) {
      error = await response
        .json()
        .then((json: { error?: unknown } | null) => json?.error)
        .catch(() => undefined)
    } else {
      try {
        await response.body?.cancel()
      } catch (err) {
        logger.warn(
          { err, licenseId: current.licenseId, status: response.status },
          "license: could not cancel the refresh response body",
        )
      }
    }
    return { status: "failed", reason: failureReason(response.status, error) }
  }

  const parsed = refreshResponseSchema.safeParse(
    await response.json().catch(() => null),
  )
  if (!parsed.success) {
    logger.error(
      { licenseId: current.licenseId },
      "license: refresh returned an unreadable body",
    )
    return { status: "failed", reason: "badBody" }
  }

  const next = await verifyLicenseToken(
    parsed.data.token,
    LICENSE_PUBLIC_KEYS,
    { allowedTiers: resolveAllowedTiers() },
  )
  if (
    next.state !== "valid" ||
    next.licenseId !== current.licenseId ||
    !next.expiresAt
  ) {
    logger.error(
      { licenseId: current.licenseId, state: next.state },
      "license: refresh returned a token this deployment cannot use",
    )
    return { status: "failed", reason: "rejectedToken" }
  }

  if (!isNewerLicense(next, current)) {
    return {
      status: "unchanged",
      expiresAt: current.expiresAt ?? next.expiresAt,
    }
  }

  await licenseRepository.upsert({
    licenseId: current.licenseId,
    token: parsed.data.token,
    expiresAt: new Date(next.expiresAt),
  })
  invalidateLicenseCache()
  logger.info(
    {
      licenseId: current.licenseId,
      expiresAt: next.expiresAt,
      daysRemaining: next.daysRemaining,
    },
    "license: refreshed",
  )

  return { status: "refreshed", expiresAt: next.expiresAt }
}
