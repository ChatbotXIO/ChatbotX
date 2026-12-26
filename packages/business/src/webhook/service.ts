import { and, db, eq, inArray } from "@chatbotx.io/database/client"
import {
  type FolderType,
  messagesConditionValueSchema,
  WEBHOOK_MESSAGES_CONDITION_TYPE,
} from "@chatbotx.io/database/partials"
import {
  conditionRepository,
  type DueScanCursor,
  disableWebhook,
  inboxRepository,
  listWebhooksPaginated,
  pauseWebhookUntil,
  rescheduleWaitingWebhookDeliveries,
  resumeWebhook,
  webhookColumnsSelection,
  webhookColumnsWithoutSecrets,
} from "@chatbotx.io/database/repositories"
import { conditionModel, webhookModel } from "@chatbotx.io/database/schema"
import type { ConditionModel, WebhookModel } from "@chatbotx.io/database/types"
import { removeWebhookCache, updateWebhookCache } from "@chatbotx.io/events"
import { cacheConnections, distributedLock } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import {
  enqueueWebhookDeliveries,
  webhookBreakerKeys,
  webhookBusyKey,
} from "@chatbotx.io/worker-config"
import { BaseService } from "../base.service"
import {
  ChatbotXException,
  notFoundException,
  validationException,
} from "../errors"
import { folderService } from "../folder/service"
import { logger } from "../logger"
import { assertPublicUrl } from "../net/ssrf-guard"
import {
  type ConditionInput,
  toConditionColumnsShared as toConditionColumns,
} from "../trigger/condition-columns"
import { assertValidAdsAttentionConditions } from "./ads-attention-condition"
import { messageSubscriptionCache } from "./message-subscriptions"

/** Rows made due (and woken with one `addBulk`) per statement after a resume. */
const RESUME_RESCHEDULE_BATCH_SIZE = 1000
/** A resume stops making more rows due after this long; the rest wait for their delayed wake-ups or the sweeper. */
const RESUME_RESCHEDULE_BUDGET_MS = 5000

export const MAX_WEBHOOKS_PER_WORKSPACE = 100
const LOCK_TIMEOUT_SECONDS = 30

export type WebhookConditionInput = {
  type: string
  sourceId?: string | null
  operator?: string | null
  value?: unknown
}

/** `webhook-matcher.service.ts` shape: an active webhook with its conditions. */
export type WebhookWithConditions = WebhookModel & {
  conditions: ConditionModel[]
}

class WebhookService extends BaseService {
  /**
   * SQL-paginated webhook list with conditions joined in — shared by the
   * public API (`GET /v1/webhooks`) and the builder's webhooks page, so both
   * paginate identically instead of one loading the whole workspace.
   */
  async list(input: {
    workspaceId: string
    folderId?: string | null
    name?: string
    page: number
    perPage: number
  }): Promise<{
    data: (WebhookModel & {
      conditions: (typeof conditionModel.$inferSelect)[]
    })[]
    pageCount: number
  }> {
    const { rows, total } = await listWebhooksPaginated({
      workspaceId: input.workspaceId,
      folderId: input.folderId,
      name: input.name,
      limit: input.perPage,
      offset: (input.page - 1) * input.perPage,
    })

    const webhookIds = rows.map((webhook) => webhook.id)
    const conditionsData =
      await conditionRepository.listByWebhookIds(webhookIds)

    const data = rows.map((webhook) => ({
      ...webhook,
      conditions: conditionsData.filter(
        (condition) => condition.webhookId === webhook.id,
      ),
    }))

    return {
      data,
      pageCount: Math.ceil(total / input.perPage),
    }
  }

  /**
   * The builder create-webhook form's flow: unlike `register` (a full
   * webhook + conditions insert for a programmatic caller), this only
   * creates the row with an empty `url` — the URL is set by a later
   * generate/regenerate step. Do not consolidate the two: `register` takes
   * a distributed lock and requires a valid public URL up front, while the
   * builder's create-then-configure flow depends on this one accepting an
   * empty URL.
   */
  async create(input: {
    workspaceId: string
    data: { name: string; folderId?: string | null }
    folderType: FolderType
  }): Promise<WebhookModel> {
    const { workspaceId, data, folderType } = input

    const existingWebhooksCount = await db.$count(
      webhookModel,
      eq(webhookModel.workspaceId, workspaceId),
    )
    if (existingWebhooksCount >= MAX_WEBHOOKS_PER_WORKSPACE) {
      throw validationException("_", "validation.maxItemsReached", {
        max: MAX_WEBHOOKS_PER_WORKSPACE,
        feature: "webhooks",
      })
    }

    if (data.folderId) {
      await folderService.ensureExists({
        id: data.folderId,
        workspaceId,
        folderType,
      })
    }

    const [created] = await db
      .insert(webhookModel)
      .values({
        id: createId(),
        ...data,
        workspaceId,
        url: "",
      })
      .returning(webhookColumnsSelection())

    await this.refreshCaches(workspaceId)

    await this.audit("create", `created a new webhook (#${created.id})`)

    return created
  }

  async register(props: {
    workspaceId: string
    name: string
    url: string
    conditions: WebhookConditionInput[]
  }): Promise<WebhookModel> {
    const { workspaceId, name, url, conditions } = props

    await this.assertDeliverableUrl(url)
    await this.assertValidMessagesConditions({ workspaceId, conditions })
    await assertValidAdsAttentionConditions({ workspaceId, conditions })

    const created = await distributedLock.runExclusive({
      key: `webhook:${workspaceId}`,
      timeoutInSeconds: LOCK_TIMEOUT_SECONDS,
      fn: async () => {
        const count = await db.$count(
          webhookModel,
          eq(webhookModel.workspaceId, workspaceId),
        )
        if (count >= MAX_WEBHOOKS_PER_WORKSPACE) {
          throw new ChatbotXException(
            `Workspace has reached the maximum of ${MAX_WEBHOOKS_PER_WORKSPACE} webhooks`,
            "webhookLimitReached",
          )
        }

        return await db.transaction(async (tx) => {
          const [webhook] = await tx
            .insert(webhookModel)
            .values({ id: createId(), workspaceId, name, url })
            .returning(webhookColumnsSelection())

          await tx.insert(conditionModel).values(
            conditions.map((condition) => ({
              id: createId(),
              webhookId: webhook.id,
              type: condition.type,
              sourceId: condition.sourceId ?? null,
              operator: condition.operator ?? null,
              value: condition.value ?? null,
            })),
          )

          return webhook
        })
      },
    })

    await this.refreshCaches(workspaceId)

    await this.audit("create", `created a new webhook (#${created.id})`)

    return created
  }

  /** The trigger-style "is anyone listening" cache and the message-event subscription cache both follow every webhook change. */
  private async refreshCaches(workspaceId: string): Promise<void> {
    await Promise.all([
      updateWebhookCache(workspaceId),
      messageSubscriptionCache.invalidate(workspaceId),
    ])
  }

  private async dropCaches(workspaceId: string): Promise<void> {
    await Promise.all([
      removeWebhookCache(workspaceId),
      messageSubscriptionCache.invalidate(workspaceId),
    ])
  }

  /**
   * The one validation of `messages` conditions, shared by the builder actions
   * and the public API (both save through `register` / `updateWithConditions`):
   * at most one per webhook, a valid value (events, explicit inbox scope), and
   * every selected inbox belongs to the workspace (one query).
   */
  async assertValidMessagesConditions(input: {
    conditions: { type: string; value?: unknown }[]
    workspaceId: string
  }): Promise<void> {
    const messagesConditions = input.conditions.filter(
      (condition) => condition.type === WEBHOOK_MESSAGES_CONDITION_TYPE,
    )
    if (messagesConditions.length === 0) {
      return
    }
    if (messagesConditions.length > 1) {
      throw validationException(
        "conditions",
        "A webhook can have only one messages condition",
      )
    }
    const parsed = messagesConditionValueSchema.safeParse(
      messagesConditions[0].value,
    )
    if (!parsed.success) {
      throw validationException(
        "conditions",
        parsed.error.issues.map((issue) => issue.message).join("; "),
      )
    }
    const { inboxIds } = parsed.data
    const owned = await inboxRepository.listIdentitiesByIds({
      workspaceId: input.workspaceId,
      ids: inboxIds,
    })
    if (owned.length !== inboxIds.length) {
      throw validationException(
        "conditions",
        "One or more selected inboxes do not belong to this workspace",
      )
    }
  }

  /**
   * Makes every waiting row (a retry delay, a pause, or a past due time an earlier pause left) due now and wakes them,
   * one short batch at a time, until a batch comes back short or the time
   * budget is spent. Rows not reached keep their delayed wake-ups (queued when
   * they were settled) and the sweeper picks up the rest, so nothing is lost.
   * Waking is best effort: a failure (making the rows due or queueing them)
   * is logged and never fails the resume, which is already committed.
   */
  private async wakeWaitingDeliveries(input: {
    id: string
    workspaceId: string
  }): Promise<void> {
    const deadline = Date.now() + RESUME_RESCHEDULE_BUDGET_MS
    let batchSize: number
    let after: DueScanCursor | undefined
    try {
      do {
        const { rows: batch, last } = await rescheduleWaitingWebhookDeliveries(
          {
            after,
            limit: RESUME_RESCHEDULE_BATCH_SIZE,
            webhookId: input.id,
            workspaceId: input.workspaceId,
          },
          db,
        )
        batchSize = batch.length
        after = last ?? undefined
        try {
          await enqueueWebhookDeliveries(batch)
        } catch (err) {
          logger.warn(
            { err, webhookId: input.id },
            "Could not wake the deliveries of a resumed webhook; the sweeper will pick them up",
          )
        }
      } while (
        batchSize === RESUME_RESCHEDULE_BATCH_SIZE &&
        Date.now() < deadline
      )
    } catch (err) {
      logger.warn(
        { err, webhookId: input.id },
        "Could not make the deliveries of a resumed webhook due; the sweeper will pick them up",
      )
    }
  }

  /** Clears the temporary pause and the permanent disable ("Resume"). */
  async resume(input: { id: string; workspaceId: string }): Promise<void> {
    if (!(await resumeWebhook(input, db))) {
      throw notFoundException("Webhook not found")
    }
    await messageSubscriptionCache.invalidate(input.workspaceId)
    await this.audit("update", `resumed a webhook (#${input.id})`)
    await this.resetBreaker(input.id)
    await this.wakeWaitingDeliveries(input)
  }

  /**
   * A manual resume starts the breaker over: no pause marker, no failure
   * count, no probe, not busy, so failures after it pause the webhook
   * normally. Best effort: the resume is already committed.
   */
  private async resetBreaker(webhookId: string): Promise<void> {
    try {
      const redis = await cacheConnections.useExisting()
      const { failures, probe, tripped } = webhookBreakerKeys(webhookId)
      await redis.del(failures, probe, tripped, webhookBusyKey(webhookId))
    } catch (err) {
      logger.warn(
        { err, webhookId },
        "Could not reset the breaker of a resumed webhook",
      )
    }
  }

  /**
   * Permanent disable, for example after the endpoint answered 410. Worker
   * path: a webhook deleted since the delivery was claimed is not an error.
   */
  async disable(input: {
    id: string
    reason: string
    workspaceId: string
  }): Promise<void> {
    const isDisabled = await disableWebhook({
      id: input.id,
      workspaceId: input.workspaceId,
      disabledAt: new Date(),
      disabledReason: input.reason,
    })
    if (isDisabled) {
      await messageSubscriptionCache.invalidate(input.workspaceId)
    }
  }

  /** Circuit breaker: deliveries are pushed back until `pausedUntil` (subscriptions stay: events keep being recorded). */
  async pauseUntil(input: {
    id: string
    pausedUntil: Date
    workspaceId: string
  }): Promise<void> {
    await pauseWebhookUntil(input)
  }

  /**
   * Webhook deliveries are server-side POSTs, so the target must be a public
   * address — same guard on create and on every URL change, or an update
   * could re-point a registered webhook at an internal host.
   */
  private async assertDeliverableUrl(url: string): Promise<void> {
    try {
      await assertPublicUrl(url, "Webhook URL")
    } catch (error) {
      throw new ChatbotXException(
        error instanceof Error ? error.message : "Invalid webhook URL",
        "invalidRequestData",
        422,
      )
    }
  }

  async findWithConditionsOrFail(input: {
    workspaceId: string
    id: string
  }): Promise<WebhookWithConditions> {
    const webhook = await db.query.webhookModel.findFirst({
      columns: webhookColumnsWithoutSecrets,
      where: { id: input.id, workspaceId: input.workspaceId },
      with: { conditions: true },
    })

    if (!webhook) {
      throw notFoundException("Webhook not found")
    }

    return webhook as WebhookWithConditions
  }

  async unregister(props: { workspaceId: string; id: string }): Promise<void> {
    const { workspaceId, id } = props

    const deleted = await db
      .delete(webhookModel)
      .where(
        and(eq(webhookModel.id, id), eq(webhookModel.workspaceId, workspaceId)),
      )
      .returning({ id: webhookModel.id })

    if (deleted.length === 0) {
      throw notFoundException("Webhook not found")
    }

    await this.dropCaches(workspaceId)

    await this.audit("delete", `deleted webhook(s) (#${id})`)
  }

  /** Mirrors `triggerService.deleteMany` — bulk delete scoped to the workspace. */
  async deleteMany(input: {
    workspaceId: string
    ids: string[]
  }): Promise<void> {
    const deletedWebhooks = await db.query.webhookModel.findMany({
      where: { workspaceId: input.workspaceId, id: { in: input.ids } },
      columns: { id: true },
    })

    await db
      .delete(webhookModel)
      .where(
        and(
          eq(webhookModel.workspaceId, input.workspaceId),
          inArray(webhookModel.id, input.ids),
        ),
      )

    await this.dropCaches(input.workspaceId)

    if (deletedWebhooks.length > 0) {
      await this.audit(
        "delete",
        `deleted webhook${deletedWebhooks.length > 1 ? "s" : ""} (${deletedWebhooks.map((webhook) => `#${webhook.id}`).join(", ")})`,
      )
    }
  }

  /**
   * Updates a webhook's `url` and diffs its `conditions` (delete/update/
   * create), in one transaction. Unlike `triggerService.updateWithConditions`,
   * this updates ALL submitted conditions unconditionally (no `isSameJsonValue`
   * diff) and ALWAYS refreshes the cache — do not factor the two into one
   * shared helper, the behaviors are deliberately different.
   */
  async updateWithConditions(input: {
    workspaceId: string
    id: string
    url: string
    conditions: ConditionInput[]
  }): Promise<WebhookModel | undefined> {
    const { workspaceId, id, url, conditions } = input

    await this.assertDeliverableUrl(url)
    await this.assertValidMessagesConditions({ workspaceId, conditions })
    await assertValidAdsAttentionConditions({ workspaceId, conditions })

    const result = await db.transaction(async (tx) => {
      // Conditions are keyed by `webhookId` alone, so the workspace check has
      // to come first — otherwise a foreign id would have its conditions
      // rewritten even though the scoped `url` update below matches nothing.
      const owned = await tx.query.webhookModel.findFirst({
        where: { id, workspaceId },
        columns: { id: true },
      })
      if (!owned) {
        return
      }

      const existingConditions = await tx.query.conditionModel.findMany({
        where: {
          webhookId: id,
        },
      })

      const existingIds = new Set(existingConditions.map((c) => c.id))
      const submittedIds = new Set(
        conditions.filter((c) => c.id).map((c) => c.id as string),
      )

      const conditionsToDelete = existingConditions.filter(
        (existing) => !submittedIds.has(existing.id),
      )

      const conditionsToUpdate = conditions.filter(
        (c) => c.id && existingIds.has(c.id as string),
      )

      const conditionsToCreate = conditions.filter((c) => !c.id)

      await tx
        .update(webhookModel)
        .set({ url })
        .where(
          and(
            eq(webhookModel.workspaceId, workspaceId),
            eq(webhookModel.id, id),
          ),
        )

      if (conditionsToDelete.length > 0) {
        await tx.delete(conditionModel).where(
          inArray(
            conditionModel.id,
            conditionsToDelete.map((c) => c.id),
          ),
        )
      }

      for (const condition of conditionsToUpdate) {
        await tx
          .update(conditionModel)
          .set(toConditionColumns(condition))
          .where(eq(conditionModel.id, condition.id as string))
      }

      if (conditionsToCreate.length > 0) {
        await tx.insert(conditionModel).values(
          conditionsToCreate.map((c) => ({
            id: createId(),
            webhookId: id,
            ...toConditionColumns(c),
          })),
        )
      }

      return await tx.query.webhookModel.findFirst({
        columns: webhookColumnsWithoutSecrets,
        where: {
          id,
          workspaceId,
        },
      })
    })

    await this.refreshCaches(workspaceId)

    if (result) {
      await this.audit("update", `updated a webhook (#${result.id})`)
    }

    return result
  }

  /**
   * Applies a settings patch after diffing against the current row — a
   * no-op submit returns early without writing or auditing. Keeps the same
   * `enabled`/`disabled` vs `updated` audit branching as
   * `triggerService.updateSettings`.
   */
  async updateSettings(input: {
    workspaceId: string
    id: string
    name?: string
    active?: boolean
  }): Promise<void> {
    const { workspaceId, id, ...patch } = input

    const webhook = await db.query.webhookModel.findFirst({
      columns: webhookColumnsWithoutSecrets,
      where: {
        id,
        workspaceId,
      },
    })

    if (!webhook) {
      throw notFoundException("Webhook not found")
    }

    const changedEntries = Object.entries(patch).filter(
      ([key, value]) => webhook[key as keyof typeof webhook] !== value,
    )

    if (changedEntries.length === 0) {
      return
    }

    const updated = await db
      .update(webhookModel)
      .set(patch)
      .where(eq(webhookModel.id, webhook.id))
      .returning({ id: webhookModel.id })

    if (updated.length === 0) {
      return
    }

    await this.refreshCaches(workspaceId)

    const changedKeys = changedEntries.map(([key]) => key)
    let detail = `updated a webhook (#${webhook.id})`
    if (changedKeys.length === 1 && changedKeys[0] === "active") {
      detail = patch.active
        ? `enabled a webhook (#${webhook.id})`
        : `disabled a webhook (#${webhook.id})`
    }

    await this.audit("update", detail)
  }

  /** `webhook-matcher.service.ts` findAndExecuteWebhooks: every active webhook in a workspace, with conditions. */
  async listActiveWithConditions(input: {
    workspaceId: string
  }): Promise<WebhookWithConditions[]> {
    return (await db.query.webhookModel.findMany({
      columns: webhookColumnsWithoutSecrets,
      where: {
        workspaceId: input.workspaceId,
        active: true,
      },
      with: {
        conditions: true,
      },
    })) as WebhookWithConditions[]
  }
}

export const webhookService = new WebhookService()
