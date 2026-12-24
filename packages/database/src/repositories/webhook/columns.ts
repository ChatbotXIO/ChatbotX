import { getTableColumns } from "drizzle-orm"
import { webhookModel } from "../../schema"

/**
 * Drizzle relational-query `columns` exclusion for a `Webhook` read that can
 * reach a client, a cache, an event or a log. Exclusion mode selects every other
 * column (including ones added later), so only the encrypted signing secrets are
 * dropped. The secrets are read only by `findWebhookWithSigningSecrets`.
 */
export const webhookColumnsWithoutSecrets = {
  previousSigningSecret: false,
  signingSecret: false,
} as const

/**
 * The same projection for core `select()` / `returning()`: every column except
 * the secrets. A function, not a constant: it reads the schema, and importing
 * the repositories must not depend on the schema object at load time.
 */
export const webhookColumnsSelection = () =>
  Object.fromEntries(
    Object.entries(getTableColumns(webhookModel)).filter(
      ([name]) => !(name in webhookColumnsWithoutSecrets),
    ),
  ) as Omit<
    ReturnType<typeof getTableColumns<typeof webhookModel>>,
    keyof typeof webhookColumnsWithoutSecrets
  >
