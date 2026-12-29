/**
 * Fills `MessengerMessageTemplate.parameterSignature` for rows written before
 * the column existed. New and synced rows get it in `syncFromMeta`; the Auto
 * fill list groups copies by it, so run this once after the migration.
 *
 * Idempotent (only rows with no signature are touched, so an interrupted run
 * resumes where it stopped) and batched (keyset by id, rows with the same
 * signature updated together).
 *
 * Usage:
 *   pnpm --filter @chatbotx.io/database backfill:messenger-template-signature -- --dry-run
 *   pnpm --filter @chatbotx.io/database backfill:messenger-template-signature
 */
import { messengerTemplateSignature } from "@chatbotx.io/flow-config"
import { and, asc, gt, inArray, isNull } from "drizzle-orm"
import { db } from "../src/client"
import { messengerMessageTemplateModel } from "../src/schema/messenger-message-template"

const isDryRun = process.argv.includes("--dry-run")
const BATCH_SIZE = 500

const main = async (): Promise<void> => {
  let cursor: string | null = null
  let scanned = 0

  for (;;) {
    const rows = await db
      .select({
        id: messengerMessageTemplateModel.id,
        parameterFormat: messengerMessageTemplateModel.parameterFormat,
        components: messengerMessageTemplateModel.components,
      })
      .from(messengerMessageTemplateModel)
      .where(
        and(
          isNull(messengerMessageTemplateModel.parameterSignature),
          cursor === null
            ? undefined
            : gt(messengerMessageTemplateModel.id, cursor),
        ),
      )
      .orderBy(asc(messengerMessageTemplateModel.id))
      .limit(BATCH_SIZE)

    if (rows.length === 0) {
      break
    }
    cursor = rows.at(-1)?.id ?? null
    scanned += rows.length

    const idsBySignature = new Map<string, string[]>()
    for (const row of rows) {
      const signature = messengerTemplateSignature(row)
      idsBySignature.set(signature, [
        ...(idsBySignature.get(signature) ?? []),
        row.id,
      ])
    }

    if (!isDryRun) {
      for (const [signature, ids] of idsBySignature) {
        await db
          .update(messengerMessageTemplateModel)
          .set({ parameterSignature: signature })
          // Only a row still without one: a sync may have written a newer
          // signature since the read, which this must not overwrite.
          .where(
            and(
              inArray(messengerMessageTemplateModel.id, ids),
              isNull(messengerMessageTemplateModel.parameterSignature),
            ),
          )
      }
    }
  }

  console.log(
    `${isDryRun ? "Would set" : "Set"} the parameter signature of ${scanned} Messenger templates`,
  )
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Messenger template signature backfill failed:", error)
    process.exit(1)
  })
