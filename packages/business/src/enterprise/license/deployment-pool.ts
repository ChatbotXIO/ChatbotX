import { instanceSettingRepository } from "@chatbotx.io/database/repositories/instance-setting"
import {
  DEPLOYMENT_POOL_EMAIL,
  userRepository,
} from "@chatbotx.io/database/repositories/user"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import type { UserQuotaModel } from "@chatbotx.io/database/types"
import { isEnterprise } from "../../keys"
import { logger } from "../../logger"
import {
  LICENSE_LIMIT_KEYS,
  LICENSE_LIMIT_TO_QUOTA_METRIC,
  type LicenseLimitKey,
  type LicenseQuotaMetric,
  type ResolvedLicenseLimit,
  resolveLicenseLimit,
} from "./schema"
import { getLicense, isLicenseEntitled } from "./service"


/**
 * Metrics whose pool counters live in Redis only: written per message/contact,
 * so a DB write per event would hammer one hot row. `syncDeploymentQuota`
 * grounds the DB columns on a schedule instead.
 */
export const DEPLOYMENT_REDIS_ONLY_METRICS: ReadonlySet<string> = new Set([
  "mac",
  "botMessages",
  "monthlyBotMessages",
])

let poolUserId: Promise<string | null> | undefined

/** Creates the pool owner row if needed (enterprise only); idempotent. */
export const ensureDeploymentPoolUser = (): Promise<string> =>
  userRepository.ensureSystemUser({
    email: DEPLOYMENT_POOL_EMAIL,
    name: "License pool",
    tenantId: ROOT_TENANT_ID,
  })

/**
 * Pool owner id, memoized per process. `null` outside the enterprise edition
 * or before `ensureDeploymentPoolUser` has run anywhere (no pool yet).
 */
export const getDeploymentPoolUserId = (): Promise<string | null> => {
  if (!isEnterprise()) {
    return Promise.resolve(null)
  }
  poolUserId ??= userRepository
    .findSystemUserId({
      email: DEPLOYMENT_POOL_EMAIL,
      tenantId: ROOT_TENANT_ID,
    })
    .then((id) => {
      if (id === null) {
        // Do not memoize a miss: another process may create the row later.
        poolUserId = undefined
      }
      return id
    })
    .catch((err) => {
      poolUserId = undefined
      logger.warn({ err }, "license: could not resolve the deployment pool user")
      return null
    })
  return poolUserId
}

export const resetDeploymentPoolUserCache = (): void => {
  poolUserId = undefined
}

export const isDeploymentPoolUser = async (userId: string): Promise<boolean> =>
  (await getDeploymentPoolUserId()) === userId

const QUOTA_LIMIT_COLUMN: Partial<
  Record<LicenseQuotaMetric, keyof UserQuotaModel>
> = {
  workspaces: "workspacesLimit",
  channels: "channelsLimit",
  teamMembers: "teamMembersLimit",
  mac: "macLimit",
  botMessages: "botMessagesLimit",
  monthlyBotMessages: "monthlyBotMessagesLimit",
}

/** Per-metric limit as shown to admins (base) vs enforced (hard ceiling). */
export type DeploymentLimitView = Record<
  LicenseLimitKey,
  (ResolvedLicenseLimit & { used: number }) | null
>

/**
 * Overlay license limits onto the pool's stored usage row. The gate value is
 * the hard ceiling; absent/unlimited keys and any non-entitled license state
 * (missing, invalid, expired past grace) yield no limit. Never persisted.
 */
export const overlayLicenseLimits = async (
  row: UserQuotaModel | null,
  userId: string,
): Promise<UserQuotaModel | null> => {
  const license = await getLicense()
  const entitled = isLicenseEntitled(license.state)
  const base = row ?? ({ userId } as UserQuotaModel)
  const overlaid = { ...base } as Record<string, unknown>

  // The deployment meters MAC per UTC calendar month. The period is derived,
  // not stored, so a rollover can never be missed; `syncDeploymentQuota` resets
  // the live counters when it observes the new month.
  const now = new Date()
  overlaid.periodStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  )
  overlaid.periodEnd = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
  )

  for (const key of LICENSE_LIMIT_KEYS) {
    const column = QUOTA_LIMIT_COLUMN[LICENSE_LIMIT_TO_QUOTA_METRIC[key]]
    if (!column) {
      continue
    }
    const resolved = entitled ? resolveLicenseLimit(license, key) : null
    overlaid[column] = resolved ? resolved.hardCeiling : null
  }
  return overlaid as UserQuotaModel
}

export const getDeploymentLimit = async (
  key: LicenseLimitKey,
): Promise<ResolvedLicenseLimit | null> => {
  const license = await getLicense()
  return isLicenseEntitled(license.state)
    ? resolveLicenseLimit(license, key)
    : null
}

/** Stable per-installation id (uuid), generated once and kept across restores. */
export const getInstallationId = (): Promise<string> =>
  instanceSettingRepository.getOrCreate(
    "license.installationId",
    crypto.randomUUID(),
  )
