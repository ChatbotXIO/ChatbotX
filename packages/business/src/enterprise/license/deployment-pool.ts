import { utcMonthBounds } from "@chatbotx.io/analytics/mac-period"
import { instanceSettingRepository } from "@chatbotx.io/database/repositories/instance-setting"
import { userRepository } from "@chatbotx.io/database/repositories/user"
import type { UserQuotaModel } from "@chatbotx.io/database/types"
import { isEnterprise } from "../../keys"
import { logger } from "../../logger"
import {
  LICENSE_LIMIT_KEYS,
  LICENSE_LIMIT_TO_QUOTA_METRIC,
  type LicenseQuotaMetric,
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
  userRepository.ensureDeploymentPoolUser()

/**
 * Pool owner id, memoized per process. `null` outside the enterprise edition
 * or before `ensureDeploymentPoolUser` has run anywhere (no pool yet).
 */
export const getDeploymentPoolUserId = (): Promise<string | null> => {
  if (!isEnterprise()) {
    return Promise.resolve(null)
  }
  poolUserId ??= userRepository
    .findDeploymentPoolUserId()
    .then((id) => {
      if (id === null) {
        // Do not memoize a miss: another process may create the row later.
        poolUserId = undefined
      }
      return id
    })
    .catch((err) => {
      poolUserId = undefined
      logger.warn(
        { err },
        "license: could not resolve the deployment pool user",
      )
      return null
    })
  return poolUserId
}

export const isDeploymentPoolUser = async (userId: string): Promise<boolean> =>
  (await getDeploymentPoolUserId()) === userId

const EMPTY_POOL_USAGE = {
  contactsUsed: 0,
  workspacesUsed: 0,
  channelsUsed: 0,
  teamMembersUsed: 0,
  subAccountsUsed: 0,
  macUsed: 0,
  botMessagesUsed: 0,
  monthlyBotMessagesUsed: 0,
  botMessagesTopUpGranted: 0,
} as const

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
  // A pool with no stored row yet (fresh install before the first sync) has
  // zero usage; leaving the used fields undefined would fail every capacity
  // check (`undefined < limit` is false) and block creation.
  const base = row ?? ({ userId, ...EMPTY_POOL_USAGE } as UserQuotaModel)
  const overlaid = { ...base } as Record<string, unknown>

  // The deployment meters MAC per UTC calendar month. The period is derived,
  // not stored, so a rollover can never be missed; `syncDeploymentQuota` resets
  // the live counters when it observes the new month.
  const { start, end } = utcMonthBounds(new Date())
  overlaid.periodStart = start
  overlaid.periodEnd = end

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

/** Stable per-installation id (uuid), generated once and kept across restores. */
export const getInstallationId = (): Promise<string> =>
  instanceSettingRepository.getOrCreate(
    "license.installationId",
    crypto.randomUUID(),
  )

export { utcMonthBounds } from "@chatbotx.io/analytics/mac-period"
