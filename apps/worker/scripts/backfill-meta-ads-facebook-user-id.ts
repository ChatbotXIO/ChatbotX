/**
 * Fills `facebookUserId` on Facebook Ads, Click-to-Message and Marketing
 * Messages connections stored before it was recorded.
 *
 * Run once after deploying the "revoke only unused Meta ads permissions"
 * change. Until a row is filled it counts as an unknown owner and blocks a
 * revoke only inside its own workspace (safe, but permissions are then kept
 * there).
 *
 * Usage:
 *   pnpm --filter worker backfill:meta-ads-facebook-user-id
 *
 * Idempotent and safe to re-run: bounded keyset pages, one Graph `/me` call per
 * row. A rejected token (190) flags the row `invalid`; a transient failure
 * leaves it unknown and the exit code is 1 so a re-run picks it up.
 */
import { backfillMetaAdsFacebookUserIds } from "@chatbotx.io/business/meta-ads-grant/backfill"
import { logger } from "../src/lib/logger"

const LOG_PREFIX = "[backfillMetaAdsFacebookUserId]"

backfillMetaAdsFacebookUserIds()
  .then((summary) => {
    process.exit(summary.skipped > 0 ? 1 : 0)
  })
  .catch((err: unknown) => {
    logger.error({ err }, `${LOG_PREFIX} crashed`)
    process.exit(1)
  })
