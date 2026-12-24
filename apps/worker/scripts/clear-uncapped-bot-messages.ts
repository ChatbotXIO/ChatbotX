/**
 * Zeroes the lifetime bot-message count (`UserQuota.botMessagesUsed`) on rows
 * whose plan has no lifetime cap. Those messages were counted before the count
 * froze without a cap, and would count against a later lifetime cap.
 *
 * Rows that received a message pack are only listed: what was used of the pack
 * before is unknown, so support decides per row. Rows without a plan of their
 * own are left alone: whether the default plan caps them is not in the row.
 *
 * Run once, after every worker and builder instance runs the frozen count.
 *
 * Usage (dry run unless `--apply`):
 *   cd apps/worker
 *   pnpm exec dotenv -e ../../.env -- tsx scripts/clear-uncapped-bot-messages.ts [--apply]
 *
 * Idempotent and safe to re-run: bounded keyset pages, one guarded update per
 * row. An unknown flag throws.
 */
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import { userQuotaService } from "@chatbotx.io/business"
import { logger } from "../src/lib/logger"

const LOG_PREFIX = "[clearUncappedBotMessages]"
const PAGE_SIZE = 500

export const clearUncappedBotMessageRows = async (argv: string[]) => {
  // `pnpm run script -- ...` may forward a bare `--`.
  const { values } = parseArgs({
    args: argv.filter((arg) => arg !== "--"),
    options: { apply: { type: "boolean", default: false } },
  })

  const summary = { apply: values.apply, cleared: 0, withPack: 0 }
  let afterUserId: string | null = null
  do {
    const rows = await userQuotaService.listUncappedBotMessageRows({
      afterUserId,
      limit: PAGE_SIZE,
    })
    for (const row of rows) {
      if (row.botMessagesTopUpGranted !== 0) {
        summary.withPack += 1
        logger.warn(row, `${LOG_PREFIX} has a message pack, left unchanged`)
        continue
      }
      // Logged before the write, with the old count, so a row can be restored.
      logger.info(
        row,
        `${LOG_PREFIX} ${values.apply ? "clearing" : "would clear"}`,
      )
      const cleared = values.apply
        ? await userQuotaService.clearUncappedBotMessages(row.userId)
        : true
      if (cleared) {
        summary.cleared += 1
      } else {
        logger.info(row, `${LOG_PREFIX} no longer qualifies, left unchanged`)
      }
    }
    afterUserId =
      rows.length === PAGE_SIZE ? (rows.at(-1)?.userId ?? null) : null
  } while (afterUserId)

  logger.info(summary, `${LOG_PREFIX} done`)
  return summary
}

const isDirectRun =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href

if (isDirectRun) {
  clearUncappedBotMessageRows(process.argv.slice(2))
    .then(() => process.exit(0))
    .catch((err: unknown) => {
      logger.error({ err }, `${LOG_PREFIX} failed`)
      process.exit(1)
    })
}
