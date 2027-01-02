import {
  and,
  type DatabaseClient,
  db,
  eq,
  inArray,
  or,
  sql,
} from "../../client"
import {
  adsConversionRuleModel,
  messengerMessageTemplateModel,
  whatsappMessageTemplateModel,
} from "../../schema"
import type { AdsConversionRuleModel } from "../../types"
import { isBigintId } from "../../utils"

export type AdsConversionRuleListFilters = {
  channel?: AdsConversionRuleModel["channel"]
  enabled?: AdsConversionRuleModel["enabled"]
  integrationWhatsappId?: string
  // Additive channel-scoped filters (Phase 2 generalization) — omitted
  // keeps every pre-Phase-1 caller's WhatsApp-only behavior unchanged.
  integrationMessengerId?: string
  integrationInstagramId?: string
}

export type AdsConversionRuleCreateValues = Omit<
  typeof adsConversionRuleModel.$inferInsert,
  "id"
>

export type AdsConversionRuleUpdateValues = Partial<
  Omit<typeof adsConversionRuleModel.$inferInsert, "id" | "workspaceId">
>

/** The integration column a rule of each ads channel keeps its destination in. */
export type AdsConversionRuleIntegrationColumn =
  | "integrationWhatsappId"
  | "integrationMessengerId"
  | "integrationInstagramId"

/**
 * One distinct rule configuration of the other destinations and the destinations
 * (`<channel>:<integration id>`) that have it enabled.
 */
export type AdsConversionRuleSuggestionGroup = Pick<
  AdsConversionRuleModel,
  | "eventType"
  | "trigger"
  | "valueSource"
  | "value"
  | "currency"
  | "frequency"
  | "audience"
> & { destinations: string[] }

/** Most distinct configurations one suggestion pass reads, most used first. */
export const SUGGESTION_GROUP_LIMIT = 200

const workspaceRuleFilter = (input: { id: string; workspaceId: string }) =>
  and(
    eq(adsConversionRuleModel.id, input.id),
    eq(adsConversionRuleModel.workspaceId, input.workspaceId),
  )

export const adsConversionRuleRepository = {
  listByWorkspace(
    workspaceId: string,
    filters: AdsConversionRuleListFilters = {},
    tx: DatabaseClient = db,
  ): Promise<AdsConversionRuleModel[]> {
    return tx.query.adsConversionRuleModel.findMany({
      where: {
        workspaceId,
        channel: filters.channel,
        enabled: filters.enabled,
        integrationWhatsappId: filters.integrationWhatsappId,
        integrationMessengerId: filters.integrationMessengerId,
        integrationInstagramId: filters.integrationInstagramId,
      },
      orderBy: { createdAt: "asc" },
    })
  },

  /**
   * The enabled rules of the workspace whose trigger is of this type, in one
   * query on the workspace prefix of the (workspaceId, channel, enabled) index.
   * Doubles as the rule-existence check of the in-transaction evaluators.
   */
  listEnabledByTriggerType(
    input: {
      workspaceId: string
      triggerType: AdsConversionRuleModel["trigger"]["type"]
    },
    tx: DatabaseClient = db,
  ): Promise<AdsConversionRuleModel[]> {
    return tx
      .select()
      .from(adsConversionRuleModel)
      .where(
        and(
          eq(adsConversionRuleModel.workspaceId, input.workspaceId),
          eq(adsConversionRuleModel.enabled, true),
          sql`${adsConversionRuleModel.trigger}->>'type' = ${input.triggerType}`,
        ),
      )
      .orderBy(adsConversionRuleModel.createdAt)
  },

  async findWorkspaceRule(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<AdsConversionRuleModel | null> {
    const row = await tx.query.adsConversionRuleModel.findFirst({
      where: {
        id: input.id,
        workspaceId: input.workspaceId,
      },
    })

    return row ?? null
  },

  async create(
    values: AdsConversionRuleCreateValues,
    tx: DatabaseClient = db,
  ): Promise<AdsConversionRuleModel> {
    const [row] = await tx
      .insert(adsConversionRuleModel)
      .values(values)
      .returning()

    if (!row) {
      throw new Error("Failed to create ads conversion rule")
    }

    return row
  },

  /**
   * With `expectedUpdatedAt` the write is an atomic compare-and-swap: the row is
   * only changed while its `updatedAt` still equals the value the caller read, so
   * two editors never silently overwrite each other. The column keeps
   * microseconds but a JS `Date` (and the JSON a caller echoes back) holds
   * milliseconds, so the comparison is at millisecond precision. Null when nothing changed
   * (no such rule, or it changed meanwhile); the caller tells the two apart with
   * a scoped existence check.
   */
  async update(
    input: {
      id: string
      workspaceId: string
      values: AdsConversionRuleUpdateValues
      expectedUpdatedAt?: Date
    },
    tx: DatabaseClient = db,
  ): Promise<AdsConversionRuleModel | null> {
    const [row] = await tx
      .update(adsConversionRuleModel)
      .set({
        ...input.values,
        updatedAt: sql`GREATEST(
          date_trunc('milliseconds', clock_timestamp()),
          date_trunc('milliseconds', ${adsConversionRuleModel.updatedAt}) + interval '1 millisecond'
        )`,
      })
      .where(
        and(
          workspaceRuleFilter(input),
          input.expectedUpdatedAt
            ? sql`date_trunc('milliseconds', ${adsConversionRuleModel.updatedAt}) = ${input.expectedUpdatedAt.toISOString()}::timestamptz`
            : undefined,
        ),
      )
      .returning()

    return row ?? null
  },

  /**
   * Serializes everything that creates rules for one destination until the end
   * of the transaction (`pg_advisory_xact_lock` on the key): the equivalence
   * check and the insert that follow cannot interleave with another creator's.
   */
  async lockDestination(
    destinationKey: string,
    tx: DatabaseClient,
  ): Promise<void> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ads-conversion-rule:${destinationKey}`}, 0))`,
    )
  },

  /**
   * The enabled rules of the workspace's CONNECTED destinations, grouped in one
   * aggregate query by their configuration (event, trigger, value setup) with
   * the destinations that use each, most used first. `templateSent` rules are
   * left out: a template belongs to one integration, so the rule cannot be
   * copied to another destination. Every destination is included: the caller
   * drops the one it suggests for.
   */
  async listEnabledRuleGroups(
    input: {
      workspaceId: string
      /** Integration ids of the connected destinations, per integration column. */
      connectedIntegrationIds: Record<
        AdsConversionRuleIntegrationColumn,
        string[]
      >
      /** Groups the caller drops after the read, added to the cap. */
      extraLimit?: number
    },
    tx: DatabaseClient = db,
  ): Promise<AdsConversionRuleSuggestionGroup[]> {
    const destinationConditions = (
      Object.entries(input.connectedIntegrationIds) as [
        AdsConversionRuleIntegrationColumn,
        string[],
      ][]
    ).flatMap(([name, ids]) =>
      ids.length > 0 ? [inArray(adsConversionRuleModel[name], ids)] : [],
    )
    if (destinationConditions.length === 0) {
      return []
    }

    const destination = sql<string>`${adsConversionRuleModel.channel}::text || ':' || coalesce(${adsConversionRuleModel.integrationWhatsappId}, ${adsConversionRuleModel.integrationMessengerId}, ${adsConversionRuleModel.integrationInstagramId})`
    return await tx
      .select({
        eventType: adsConversionRuleModel.eventType,
        trigger: adsConversionRuleModel.trigger,
        valueSource: adsConversionRuleModel.valueSource,
        value: adsConversionRuleModel.value,
        currency: adsConversionRuleModel.currency,
        frequency: adsConversionRuleModel.frequency,
        audience: adsConversionRuleModel.audience,
        destinations: sql<string[]>`array_agg(DISTINCT ${destination})`,
      })
      .from(adsConversionRuleModel)
      .where(
        and(
          eq(adsConversionRuleModel.workspaceId, input.workspaceId),
          eq(adsConversionRuleModel.enabled, true),
          sql`${adsConversionRuleModel.trigger}->>'type' <> 'templateSent'`,
          or(...destinationConditions),
        ),
      )
      .groupBy(
        adsConversionRuleModel.eventType,
        adsConversionRuleModel.trigger,
        adsConversionRuleModel.valueSource,
        adsConversionRuleModel.value,
        adsConversionRuleModel.currency,
        adsConversionRuleModel.frequency,
        adsConversionRuleModel.audience,
      )
      .orderBy(
        sql`count(DISTINCT ${destination}) DESC`,
        adsConversionRuleModel.eventType,
        sql`min(${adsConversionRuleModel.id})`,
      )
      .limit(SUGGESTION_GROUP_LIMIT + (input.extraLimit ?? 0))
  },

  /**
   * The ids among `templateIds` that belong to the destination's own integration
   * (a WhatsApp template of that number, a Messenger template of that Page). An
   * id that is not a valid bigint (stored triggers hold free text) names no row:
   * it is never sent to the database, so it is simply not owned.
   */
  async listOwnedTemplateIds(
    input: {
      channel: "whatsapp" | "messenger"
      integrationId: string
      templateIds: string[]
    },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const templateIds = input.templateIds.filter(isBigintId)
    if (templateIds.length === 0) {
      return []
    }
    const owned = {
      whatsapp: () =>
        tx
          .select({ id: whatsappMessageTemplateModel.id })
          .from(whatsappMessageTemplateModel)
          .where(
            and(
              eq(
                whatsappMessageTemplateModel.integrationWhatsappId,
                input.integrationId,
              ),
              inArray(whatsappMessageTemplateModel.id, templateIds),
            ),
          ),
      messenger: () =>
        tx
          .select({ id: messengerMessageTemplateModel.id })
          .from(messengerMessageTemplateModel)
          .where(
            and(
              eq(
                messengerMessageTemplateModel.integrationMessengerId,
                input.integrationId,
              ),
              inArray(messengerMessageTemplateModel.id, templateIds),
            ),
          ),
    } satisfies Record<
      typeof input.channel,
      () => Promise<{ id: unknown }[]> | PromiseLike<{ id: unknown }[]>
    >
    return (await owned[input.channel]()).map((row) => String(row.id))
  },

  async delete(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<AdsConversionRuleModel | null> {
    const [row] = await tx
      .delete(adsConversionRuleModel)
      .where(workspaceRuleFilter(input))
      .returning()

    return row ?? null
  },
}
