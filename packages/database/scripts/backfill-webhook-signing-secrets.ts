/**
 * Gives every existing webhook a signing secret (they are signed from then on).
 * Run by ops once after the migration; NOT run automatically. A webhook that
 * has none is also given one lazily at its first delivery or reveal, so a
 * skipped or partial run is safe.
 *
 * Usage:
 *   pnpm --filter @chatbotx.io/database backfill:webhook-signing-secrets [-- --dry-run]
 *
 * Idempotent and safe against live traffic: the secret is written by a
 * compare-and-set onto NULL, so a webhook that got a secret meanwhile keeps it.
 */
import { encryptUtils } from "@chatbotx.io/encryption"
import { toLoggableDatabaseError } from "../src/client"
import {
  generateWebhookSigningSecret,
  webhookSigningSecretAad,
} from "../src/partials/webhook"
import {
  compareAndSetWebhookSigningSecret,
  listWebhookSecretRowsAfter,
} from "../src/repositories/webhook"

const BATCH_SIZE = 200
const isDryRun = process.argv.includes("--dry-run")

const main = async (): Promise<void> => {
  let afterId: string | null = null
  let missing = 0
  let written = 0
  let skippedChanged = 0
  let errors = 0
  while (true) {
    const page = await listWebhookSecretRowsAfter({
      afterId,
      limit: BATCH_SIZE,
      withoutSecret: true,
    })
    for (const row of page) {
      missing++
      if (isDryRun) {
        continue
      }
      try {
        const encrypted = await encryptUtils.encryptText(
          generateWebhookSigningSecret(),
          webhookSigningSecretAad(row.workspaceId, row.id),
        )
        const isWritten = await compareAndSetWebhookSigningSecret({
          id: row.id,
          workspaceId: row.workspaceId,
          expectedSigningSecret: null,
          signingSecret: JSON.stringify(encrypted),
          previousSigningSecret: null,
          previousSecretExpiresAt: null,
        })
        if (isWritten) {
          written++
        } else {
          skippedChanged++
        }
      } catch (error) {
        console.error(
          `[webhookId:${row.id}] Failed:`,
          toLoggableDatabaseError(error),
        )
        errors++
      }
    }
    afterId = page.at(-1)?.id ?? null
    if (page.length < BATCH_SIZE) {
      break
    }
  }
  console.log(
    isDryRun
      ? `Dry run: ${missing} webhooks have no signing secret.`
      : `Backfill complete: ${written} written, ${skippedChanged} got one meanwhile, ${errors} errors (of ${missing} without a secret).`,
  )
  if (errors > 0) {
    process.exit(1)
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Backfill failed:", error)
    process.exit(1)
  })
