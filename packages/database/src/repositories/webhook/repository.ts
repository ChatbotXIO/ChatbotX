import { and, count, type DatabaseClient, db, eq, isNull } from "../../client"
import { rootFolderId } from "../../partials"
import { triggerEventTypes } from "../../partials/trigger"
import { WEBHOOK_MESSAGES_CONDITION_TYPE } from "../../partials/webhook"
import { conditionModel, webhookModel } from "../../schema"
import type { WebhookModel } from "../../types"
import {
  webhookColumnsSelection,
  webhookColumnsWithoutSecrets,
} from "./columns"

export type { DateTimeContactCustomFieldRow } from "../contact-custom-field"
export { listContactCustomFieldsForDateTimeSweep } from "../contact-custom-field"

export type DateTimeWebhookConditionRow = {
  sourceId: string | null
  type: string
  value: unknown
}

export type ActiveDateTimeWebhookRow = {
  conditions: DateTimeWebhookConditionRow[]
  id: string
  workspace: { timezone: string | null } | null
  workspaceId: string
}

export async function listActiveDateTimeWebhooks(params: {
  cursor?: string
  limit: number
}): Promise<{
  nextCursor: string | undefined
  webhooks: ActiveDateTimeWebhookRow[]
}> {
  const activeWebhooks = await db.query.webhookModel.findMany({
    columns: webhookColumnsWithoutSecrets,
    where: {
      active: true,
      ...(params.cursor ? { id: { gt: params.cursor } } : {}),
    },
    with: {
      conditions: true,
      workspace: true,
    },
    limit: params.limit,
    orderBy: { id: "asc" },
  })

  const webhooks = activeWebhooks
    .map((webhook) => ({
      id: webhook.id,
      workspaceId: webhook.workspaceId,
      workspace: webhook.workspace,
      conditions: webhook.conditions.filter(
        (condition) =>
          condition.type === triggerEventTypes.enum.dateTimeBasedTrigger,
      ),
    }))
    .filter((webhook) => webhook.conditions.length > 0)

  return {
    webhooks,
    nextCursor:
      activeWebhooks.length === params.limit
        ? activeWebhooks.at(-1)?.id
        : undefined,
  }
}

/**
 * Paginated webhook rows, SQL-builder style. Webhooks use `rootFolderId` as
 * the root-folder sentinel (unlike triggers, which use `""`) — preserve each
 * verbatim, do not unify them.
 */
export async function listWebhooksPaginated(
  input: {
    workspaceId: string
    folderId?: string | null
    name?: string
    limit: number
    offset: number
  },
  tx: DatabaseClient = db,
): Promise<{ rows: WebhookModel[]; total: number }> {
  const conditions = [eq(webhookModel.workspaceId, input.workspaceId)]

  if (input.folderId !== undefined) {
    const folderId =
      input.folderId === null || input.folderId === rootFolderId
        ? null
        : input.folderId
    if (folderId === null) {
      conditions.push(isNull(webhookModel.folderId))
    } else {
      conditions.push(eq(webhookModel.folderId, folderId))
    }
  }

  if (input.name) {
    conditions.push(eq(webhookModel.name, input.name))
  }

  const whereClause = and(...conditions)

  const [rows, countResult] = await Promise.all([
    tx
      .select(webhookColumnsSelection())
      .from(webhookModel)
      .where(whereClause)
      .limit(input.limit)
      .offset(input.offset),
    tx.select({ count: count() }).from(webhookModel).where(whereClause),
  ])

  return { rows, total: countResult[0]?.count ?? 0 }
}

export async function findWebhookWithConditions(
  params: { id?: string; workspaceId?: string },
  tx: DatabaseClient = db,
) {
  const where: Record<string, unknown> = {}

  if (params.id) {
    where.id = params.id
  }

  if (params.workspaceId) {
    where.workspaceId = params.workspaceId
  }

  if (Object.keys(where).length === 0) {
    return null
  }

  const result = await tx.query.webhookModel.findFirst({
    columns: webhookColumnsWithoutSecrets,
    where,
    with: {
      conditions: true,
    },
  })

  return result ?? null
}

type WebhookScope = { id: string; workspaceId: string }

const webhookScopeWhere = (input: WebhookScope) =>
  and(
    eq(webhookModel.id, input.id),
    eq(webhookModel.workspaceId, input.workspaceId),
  )

/** Circuit breaker: deliveries are pushed back until `pausedUntil`. */
export async function pauseWebhookUntil(
  input: WebhookScope & { pausedUntil: Date },
  tx: DatabaseClient = db,
): Promise<void> {
  await tx
    .update(webhookModel)
    .set({ pausedUntil: input.pausedUntil })
    .where(webhookScopeWhere(input))
}

/** Permanent disable (for example the endpoint answered 410); only a resume re-enables it. */
export async function disableWebhook(
  input: WebhookScope & { disabledAt: Date; disabledReason: string },
  tx: DatabaseClient = db,
): Promise<boolean> {
  const rows = await tx
    .update(webhookModel)
    .set({
      disabledAt: input.disabledAt,
      disabledReason: input.disabledReason,
    })
    .where(webhookScopeWhere(input))
    .returning({ id: webhookModel.id })
  return rows.length > 0
}

/** Clears both the temporary pause and the permanent disable. */
export async function resumeWebhook(
  input: WebhookScope,
  tx: DatabaseClient = db,
): Promise<boolean> {
  const rows = await tx
    .update(webhookModel)
    .set({ pausedUntil: null, disabledAt: null, disabledReason: null })
    .where(webhookScopeWhere(input))
    .returning({ id: webhookModel.id })
  return rows.length > 0
}

/** The `messages` conditions of the workspace's active, not disabled webhooks: the source of the subscription cache. */
export async function listWebhookMessageSubscriptions(
  workspaceId: string,
  tx: DatabaseClient = db,
) {
  // `value` is the raw `messages` condition value; validate it with `messagesConditionValueSchema`.
  return await tx
    .select({ webhookId: webhookModel.id, value: conditionModel.value })
    .from(conditionModel)
    .innerJoin(webhookModel, eq(webhookModel.id, conditionModel.webhookId))
    .where(
      and(
        eq(webhookModel.workspaceId, workspaceId),
        eq(webhookModel.active, true),
        isNull(webhookModel.disabledAt),
        eq(conditionModel.type, WEBHOOK_MESSAGES_CONDITION_TYPE),
      ),
    )
}

/** What decides whether a webhook's deliveries may be sent now. */
export type WebhookDeliveryState = Pick<
  WebhookModel,
  "active" | "disabledAt" | "pausedUntil"
>

/** The delivery-relevant state of one webhook, `null` when it does not exist. */
export async function getWebhookDeliveryState(
  input: WebhookScope,
  tx: DatabaseClient = db,
): Promise<WebhookDeliveryState | null> {
  const [row] = await tx
    .select({
      active: webhookModel.active,
      disabledAt: webhookModel.disabledAt,
      pausedUntil: webhookModel.pausedUntil,
    })
    .from(webhookModel)
    .where(webhookScopeWhere(input))
    .limit(1)
  return row ?? null
}
