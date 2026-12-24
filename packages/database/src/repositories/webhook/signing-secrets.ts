import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  gt,
  isNull,
  lte,
  or,
  sql,
} from "../../client"
import { webhookModel } from "../../schema"

/**
 * The only module that reads or writes the encrypted signing secrets by name
 * (the source-scan guard exempts exactly this file). Everything else reads a
 * `Webhook` through `webhookColumnsWithoutSecrets`.
 */

const signingSecretColumns = {
  id: webhookModel.id,
  workspaceId: webhookModel.workspaceId,
  url: webhookModel.url,
  active: webhookModel.active,
  pausedUntil: webhookModel.pausedUntil,
  disabledAt: webhookModel.disabledAt,
  signingSecret: webhookModel.signingSecret,
  previousSigningSecret: webhookModel.previousSigningSecret,
  previousSecretExpiresAt: webhookModel.previousSecretExpiresAt,
}

/** What delivery and secret disclosure need from a webhook; the only read that returns the encrypted secrets. */
export type WebhookWithSigningSecrets = Pick<
  typeof webhookModel.$inferSelect,
  keyof typeof signingSecretColumns
>

export async function findWebhookWithSigningSecrets(
  input: { id: string; workspaceId: string },
  tx: DatabaseClient = db,
): Promise<WebhookWithSigningSecrets | null> {
  const [row] = await tx
    .select(signingSecretColumns)
    .from(webhookModel)
    .where(
      and(
        eq(webhookModel.id, input.id),
        eq(webhookModel.workspaceId, input.workspaceId),
      ),
    )
    .limit(1)
  return row ?? null
}

/**
 * Atomic compare-and-set of the signing secret: writes only while the stored
 * secret still equals `expectedSigningSecret` (NULL for a first secret), so two
 * concurrent rotations cannot both win. `previous*` keep the replaced secret for
 * the grace window. A rotation passes `refuseGraceActiveAt`: it then also writes only when
 * no previous secret is still inside its grace window at that instant (a second
 * rotation would overwrite it and cut it short); key re-encryption and the first
 * secret leave it out. `false` when another writer got there first or the grace
 * window is still open.
 */
export async function compareAndSetWebhookSigningSecret(
  input: {
    expectedSigningSecret: string | null
    id: string
    previousSecretExpiresAt: Date | null
    previousSigningSecret: string | null
    refuseGraceActiveAt?: Date
    signingSecret: string
    workspaceId: string
  },
  tx: DatabaseClient = db,
): Promise<boolean> {
  const rows = await tx
    .update(webhookModel)
    .set({
      signingSecret: input.signingSecret,
      previousSigningSecret: input.previousSigningSecret,
      previousSecretExpiresAt: input.previousSecretExpiresAt,
    })
    .where(
      and(
        eq(webhookModel.id, input.id),
        eq(webhookModel.workspaceId, input.workspaceId),
        sql`${webhookModel.signingSecret} IS NOT DISTINCT FROM ${input.expectedSigningSecret}`,
        input.refuseGraceActiveAt
          ? or(
              isNull(webhookModel.previousSecretExpiresAt),
              lte(
                webhookModel.previousSecretExpiresAt,
                input.refuseGraceActiveAt,
              ),
            )
          : undefined,
      ),
    )
    .returning({ id: webhookModel.id })
  return rows.length > 0
}

const secretRowColumns = {
  id: webhookModel.id,
  workspaceId: webhookModel.workspaceId,
  signingSecret: webhookModel.signingSecret,
  previousSigningSecret: webhookModel.previousSigningSecret,
  previousSecretExpiresAt: webhookModel.previousSecretExpiresAt,
}

export type WebhookSecretRow = Pick<
  WebhookWithSigningSecrets,
  keyof typeof secretRowColumns
>

/**
 * Webhooks after `afterId` (keyset by id) with their encrypted secrets, for the
 * encryption-key rotation and the signing-secret backfill only. `withoutSecret`
 * restricts it to webhooks that have none yet.
 */
export async function listWebhookSecretRowsAfter(
  input: { afterId: string | null; limit: number; withoutSecret?: boolean },
  tx: DatabaseClient = db,
): Promise<WebhookSecretRow[]> {
  return await tx
    .select(secretRowColumns)
    .from(webhookModel)
    .where(
      and(
        input.afterId === null ? undefined : gt(webhookModel.id, input.afterId),
        input.withoutSecret ? isNull(webhookModel.signingSecret) : undefined,
      ),
    )
    .orderBy(asc(webhookModel.id))
    .limit(input.limit)
}
