/**
 * Requests deletion of the accounts the removed anonymous sign-in left behind.
 * Each one goes through the normal account deletion: sessions and tokens are
 * revoked at once, the purge follows about a day later.
 *
 * - Empty account: deleted with `--apply`.
 * - Used account (owns a workspace, has a membership, a linked `Account` or a
 *   `UserQuota` row): may be a real person, and deleting a paying user cancels
 *   the plan without refund. Only listed, unless `--include-used` is added
 *   after someone reviewed the list.
 * - Tenant owner: never deleted, because that deletes every sub-account.
 *
 * The service checks this again under the user row lock, so an account that
 * changed since it was listed is kept.
 *
 * The deletion log names the user as the requester; only this script's log
 * tells that it was a cleanup, so keep it. `--apply` refuses to run when
 * `LOG_LEVEL` drops info lines.
 *
 * Run after builder and portal are deployed without the anonymous sign-in,
 * from a checkout with dependencies installed and the target's `DATABASE_URL`,
 * `NEXT_PUBLIC_EDITION` and Redis URLs. The jobs that close billing go to
 * `REDIS_QUEUE_BULK_URL`, else `REDIS_QUEUE_URL`, else `REDIS_URL`: set every
 * one the target sets, or the jobs land in the wrong queue. `--apply` checks
 * that this queue answers, not that it is the right one.
 *
 * Usage (dry run unless `--apply`):
 *   cd apps/worker
 *   pnpm exec dotenv -e ../../.env -- tsx scripts/remove-anonymous-users.ts [--apply] [--include-used] [--limit N]
 *
 * `--limit N` stops after N accounts (failed ones count), to split a large
 * cleanup: the purge is shared with real users' requests.
 *
 * A re-run skips accounts already awaiting deletion. A failing account is
 * logged and the script goes on, then exits 1. The failure may come after the
 * deletion was committed: the log line then has `deletionRequested: true`, the
 * account will be purged, but a re-run does not list it or finish what was
 * left (cache invalidation), so look at its error. An invalid option throws.
 */
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import {
  AnonymousAccountKeptError,
  anonymousAccountUse,
  userService,
} from "@chatbotx.io/business"
import { quotaQueue } from "@chatbotx.io/worker-config"
import { logger } from "../src/lib/logger"

const LOG_PREFIX = "[removeAnonymousUsers]"
const PAGE_SIZE = 100
const QUEUE_CHECK_TIMEOUT_MS = 10_000
const POSITIVE_INTEGER = /^[1-9]\d*$/

type AnonymousAccount = Awaited<
  ReturnType<typeof userService.listAnonymousAccounts>
>[number]

const parseLimit = (value: string | undefined): number => {
  if (value === undefined) {
    return Number.POSITIVE_INFINITY
  }
  if (!POSITIVE_INTEGER.test(value)) {
    throw new Error(`--limit must be a positive integer, got "${value}"`)
  }
  return Number(value)
}

/**
 * The queue connection retries forever, so with Redis down the first enqueue
 * would hang after its deletion is already committed.
 */
const assertQueueReachable = async () => {
  const readQueue = async () => {
    await quotaQueue.getJobCounts("waiting")
    return true
  }
  const reachable = await Promise.race([
    readQueue(),
    new Promise<false>((resolve) => {
      setTimeout(() => resolve(false), QUEUE_CHECK_TIMEOUT_MS)
    }),
  ])
  if (!reachable) {
    throw new Error("The quota queue's Redis does not answer, nothing removed")
  }
}

const assertCanApply = async () => {
  if (!logger.isLevelEnabled("info")) {
    throw new Error("--apply needs LOG_LEVEL=info: the log is the only record")
  }
  await assertQueueReachable()
}

/** `null` when it cannot be read either. */
const isDeletionRequested = async (userId: string): Promise<boolean | null> => {
  try {
    const user = await userService.findById(userId)
    return Boolean(user?.deletionRequestedAt)
  } catch {
    return null
  }
}

export const removeAnonymousUsers = async (argv: string[]) => {
  // `pnpm run script -- ...` may forward a bare `--`.
  const { values } = parseArgs({
    args: argv.filter((arg) => arg !== "--"),
    options: {
      apply: { type: "boolean", default: false },
      "include-used": { type: "boolean", default: false },
      limit: { type: "string" },
    },
  })
  const apply = values.apply
  const includeUsed = values["include-used"]
  const limit = parseLimit(values.limit)
  if (apply) {
    await assertCanApply()
  }

  const summary = {
    apply,
    includeUsed,
    /** Deletions requested; without `--apply`, those that would be. */
    removed: 0,
    keptUsed: 0,
    keptTenantOwners: 0,
    /** No longer anonymous, or already awaiting deletion. */
    keptChanged: 0,
    failed: 0,
  }

  const keep = (
    account: AnonymousAccount,
    use: ReturnType<typeof anonymousAccountUse> | undefined,
  ) => {
    if (use === "tenantOwner") {
      summary.keptTenantOwners += 1
      logger.warn(account, `${LOG_PREFIX} owns a tenant, kept`)
    } else if (use === "used") {
      summary.keptUsed += 1
      logger.warn(account, `${LOG_PREFIX} is used, kept`)
    } else {
      summary.keptChanged += 1
      logger.warn(account, `${LOG_PREFIX} changed since it was listed, kept`)
    }
  }

  const remove = async (account: AnonymousAccount) => {
    try {
      await userService.requestAnonymousAccountDeletion({
        includeUsed,
        userId: account.id,
      })
      summary.removed += 1
    } catch (err) {
      if (err instanceof AnonymousAccountKeptError) {
        keep(account, err.use)
        return
      }
      summary.failed += 1
      const deletionRequested = await isDeletionRequested(account.id)
      logger.error(
        { err, userId: account.id, deletionRequested },
        deletionRequested
          ? `${LOG_PREFIX} failed after the deletion was committed: it will be purged, a re-run does not list it`
          : `${LOG_PREFIX} failed`,
      )
    }
  }

  const processAccount = async (account: AnonymousAccount) => {
    const use = anonymousAccountUse(account)
    if (use === "tenantOwner" || (use === "used" && !includeUsed)) {
      keep(account, use)
      return
    }
    logger.info(
      { ...account, use },
      `${LOG_PREFIX} ${apply ? "removing" : "would remove"}`,
    )
    if (apply) {
      await remove(account)
    } else {
      summary.removed += 1
    }
  }

  const limitReached = () => summary.removed + summary.failed >= limit

  let afterUserId: string | null = null
  do {
    const accounts = await userService.listAnonymousAccounts({
      afterUserId,
      limit: PAGE_SIZE,
    })
    for (const account of accounts) {
      if (limitReached()) {
        break
      }
      await processAccount(account)
    }
    afterUserId =
      accounts.length === PAGE_SIZE ? (accounts.at(-1)?.id ?? null) : null
  } while (afterUserId && !limitReached())

  logger.info(
    summary,
    `${LOG_PREFIX} ${limitReached() ? "stopped at --limit" : "done"}`,
  )
  if (summary.failed > 0) {
    throw new Error(`${summary.failed} accounts failed, see the log`)
  }
  return summary
}

const isDirectRun =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href

if (isDirectRun) {
  removeAnonymousUsers(process.argv.slice(2))
    .then(() => process.exit(0))
    .catch((err: unknown) => {
      logger.error({ err }, `${LOG_PREFIX} failed`)
      process.exit(1)
    })
}
