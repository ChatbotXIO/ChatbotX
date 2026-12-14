import { deploymentQuotaRepository } from "@chatbotx.io/database/repositories/deployment-quota"
import { isCloud, isEnterprise, keys } from "../../keys"
import { logger } from "../../logger"
import { getInstallationId } from "./deployment-pool"
import {
  getLicenseStatus,
  LICENSE_GRACE_PERIOD_DAYS,
  type LicenseStatus,
} from "./service"

const logLicenseError = (
  state: "invalid" | "missing",
  error: string | null,
): void => {
  logger.error(
    { edition: keys().NEXT_PUBLIC_EDITION, state, error },
    "This edition requires a valid LICENSE_KEY issued for this deployment. Refusing to start.",
  )
}

const logLicenseGraceWarning = ({
  customerName,
  expiresAt,
  graceEndsAt,
}: Pick<LicenseStatus, "customerName" | "expiresAt" | "graceEndsAt">): void => {
  logger.warn(
    { customerName, expiresAt, graceEndsAt },
    `License has expired. Enterprise features keep working for ${LICENSE_GRACE_PERIOD_DAYS} days after expiry — renew before graceEndsAt or this deployment falls back to the community feature set.`,
  )
}

const logLicenseLapsedWarning = ({
  customerName,
  expiresAt,
  daysRemaining,
}: Pick<
  LicenseStatus,
  "customerName" | "expiresAt" | "daysRemaining"
>): void => {
  logger.warn(
    {
      customerName,
      expiresAt,
      daysSinceExpiry: daysRemaining === null ? null : -daysRemaining,
    },
    "License expired more than the grace period ago. Enterprise features are disabled; running with the community feature set until the license is renewed.",
  )
}

/**
 * Enterprise-only bootstrap: the singleton `DeploymentQuota` row that holds
 * the deployment pool's usage, and the stable installation id sent with
 * refreshes. Neither
 * may keep a licensed deployment from starting, so failures are logged only.
 */
const ensureEnterpriseDeployment = async (): Promise<void> => {
  if (!isEnterprise()) {
    return
  }
  const [pool, installation] = await Promise.allSettled([
    deploymentQuotaRepository.ensureRow(),
    getInstallationId(),
  ])
  if (pool.status === "rejected") {
    logger.error(
      { err: pool.reason },
      "license: could not create the deployment pool row; usage counts from 0 until the first quota sync creates it",
    )
  }
  if (installation.status === "rejected") {
    logger.error(
      { err: installation.reason },
      "license: could not read or create the installation id; the next license refresh tries again",
    )
  }
}

export const assertLicenseAtStartup = async (): Promise<void> => {
  await verifyLicenseAtStartup()
  await ensureEnterpriseDeployment()
}

const verifyLicenseAtStartup = async (): Promise<void> => {
  if (!(isEnterprise() || isCloud())) {
    return
  }

  const license = await getLicenseStatus()

  if (license.state === "missing" || license.state === "invalid") {
    // An unlicensed enterprise deployment activates itself from
    // `/admin/license`, so it has to boot. A `LICENSE_KEY` that does not
    // verify is a configuration error and still stops it; a stored activation
    // token that does not verify must not, as no env change could fix it.
    if (isEnterprise() && !keys().LICENSE_KEY?.trim()) {
      logger.warn(
        { state: license.state, error: license.error },
        "No license: running with the community feature set. Set LICENSE_KEY or activate with a code on /admin/license.",
      )
      return
    }
    logLicenseError(license.state, license.error)
    process.exit(1)
    return
  }

  if (license.state === "grace") {
    logLicenseGraceWarning(license)
    return
  }

  if (license.state === "expired") {
    logLicenseLapsedWarning(license)
    return
  }

  logger.info(
    {
      tier: license.tier,
      customerName: license.customerName,
      daysRemaining: license.daysRemaining,
    },
    "License verified",
  )
}
