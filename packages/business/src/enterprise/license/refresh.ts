import { z } from "zod"
import { isCloud, isEnterprise, keys } from "../../keys"
import { logger } from "../../logger"
import { readAnchorLicenseId } from "./anchor"
import { getInstallationId } from "./deployment-pool"
import { getDeploymentUsage, recordLicenseRefresh } from "./deployment-usage"
import { LICENSE_PUBLIC_KEYS } from "./public-keys"
import type { LicenseState } from "./service"
import {
  getLicenseStatus,
  isNewerLicense,
  resolveAllowedTiers,
  resolveAnchorToken,
  storeLicenseTokenIfNewer,
  verifyLicenseToken,
} from "./service"
import { postLicenseVendor } from "./vendor-client"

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
        | "exception"
    }
  | {
      status: "refreshed" | "unchanged"
      expiresAt: string
    }

const recordOutcome = async (label: string): Promise<void> => {
  if (!isEnterprise()) {
    return
  }
  await recordLicenseRefresh(label).catch((err) => {
    logger.warn({ err }, "license: could not record the refresh outcome")
  })
}

/**
 * Remembers the outcome for the admin page; never lets bookkeeping fail a
 * refresh. A thrown refresh is recorded as `failed:exception` and rethrown, so
 * the admin page does not keep showing the last success.
 */
const withRecordedOutcome = async (
  run: () => Promise<LicenseRefreshOutcome>,
): Promise<LicenseRefreshOutcome> => {
  let outcome: LicenseRefreshOutcome
  try {
    outcome = await run()
  } catch (err) {
    logger.error({ err }, "license: refresh threw")
    await recordOutcome("failed:exception")
    throw err
  }
  if (outcome.status !== "skipped") {
    await recordOutcome(
      outcome.status === "failed" ? `failed:${outcome.reason}` : outcome.status,
    )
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
  // Independent: a failed usage read must not drop the installation id, nor
  // the other way round.
  const [installationId, usage] = await Promise.allSettled([
    getInstallationId(),
    getDeploymentUsage(),
  ])
  if (installationId.status === "rejected") {
    logger.warn(
      { err: installationId.reason },
      "license: could not read the installation id for refresh telemetry",
    )
  }
  if (usage.status === "rejected") {
    logger.warn(
      { err: usage.reason },
      "license: could not read deployment usage for refresh telemetry",
    )
  }
  return {
    ...(installationId.status === "fulfilled"
      ? { installationId: installationId.value }
      : {}),
    ...(usage.status === "fulfilled" && usage.value
      ? { usage: usage.value }
      : {}),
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
  // A stored activation token that stopped verifying carries no readable
  // claims, so the anchor still names the license to refresh.
  const licenseId =
    current.licenseId ??
    (!LICENSE_KEY?.trim() && isEnterprise()
      ? await readAnchorLicenseId()
      : undefined)
  const anchorToken = licenseId ? await resolveAnchorToken() : undefined
  if (!(licenseId && anchorToken)) {
    return { status: "skipped", reason: current.state }
  }

  if (current.state === "grace") {
    logger.warn(
      {
        licenseId,
        expiresAt: current.expiresAt,
        graceEndsAt: current.graceEndsAt,
      },
      "license: expired and running on its grace window; enterprise features stop at graceEndsAt unless a renewal arrives",
    )
  } else if (current.state === "expired") {
    logger.warn(
      { licenseId, expiresAt: current.expiresAt },
      "license: grace window elapsed; enterprise features are disabled until a renewal is issued",
    )
  }

  const telemetry = await buildTelemetry()

  const sent = await postLicenseVendor(LICENSE_REFRESH_URL, {
    token: anchorToken,
    licenseId,
    edition: NEXT_PUBLIC_EDITION,
    ...telemetry,
  })
  if (!sent.ok) {
    logger.error(
      { err: sent.err, licenseId },
      "license: refresh request failed",
    )
    return { status: "failed", reason: "requestFailed" }
  }
  const { response } = sent

  if (!response.ok) {
    logger.error(
      { licenseId, status: response.status },
      "license: refresh returned a non-OK status",
    )
    // Only 410 carries a reason worth reading (`{ error: "superseded" }`).
    let error: unknown
    if (response.status === 410) {
      error = await response
        .json()
        .then((json: { error?: unknown } | null) => json?.error)
        .catch((err) => {
          logger.warn(
            { err, licenseId },
            "license: could not read the refresh refusal body",
          )
          return
        })
    } else {
      try {
        await response.body?.cancel()
      } catch (err) {
        logger.warn(
          { err, licenseId, status: response.status },
          "license: could not cancel the refresh response body",
        )
      }
    }
    return { status: "failed", reason: failureReason(response.status, error) }
  }

  const parsed = refreshResponseSchema.safeParse(
    await response.json().catch((err) => {
      logger.warn(
        { err, licenseId },
        "license: could not parse the refresh response body",
      )
      return null
    }),
  )
  if (!parsed.success) {
    logger.error({ licenseId }, "license: refresh returned an unreadable body")
    return { status: "failed", reason: "badBody" }
  }

  const next = await verifyLicenseToken(
    parsed.data.token,
    LICENSE_PUBLIC_KEYS,
    { allowedTiers: resolveAllowedTiers() },
  )
  const rejectToken = (): LicenseRefreshOutcome => {
    logger.error(
      { licenseId, state: next.state },
      "license: refresh returned a token this deployment cannot use",
    )
    return { status: "failed", reason: "rejectedToken" }
  }

  if (
    next.state === "invalid" ||
    next.licenseId !== licenseId ||
    !next.expiresAt
  ) {
    return rejectToken()
  }

  // The same chain with no newer token (e.g. the vendor echoes the current
  // token during grace) is a no-op, whatever its state.
  if (!isNewerLicense(next, current)) {
    return {
      status: "unchanged",
      expiresAt: current.expiresAt ?? next.expiresAt,
    }
  }

  if (next.state !== "valid") {
    return rejectToken()
  }

  const stored = await storeLicenseTokenIfNewer({
    candidate: {
      ...next,
      licenseId,
      expiresAt: next.expiresAt,
    },
    token: parsed.data.token,
  })
  if (stored.status === "not_newer") {
    // Another writer stored a newer token since the cached read above.
    return {
      status: "unchanged",
      expiresAt: stored.current.expiresAt ?? next.expiresAt,
    }
  }
  logger.info(
    {
      licenseId,
      expiresAt: next.expiresAt,
      daysRemaining: next.daysRemaining,
    },
    "license: refreshed",
  )

  return { status: "refreshed", expiresAt: next.expiresAt }
}
