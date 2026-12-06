import {
  and,
  type DatabaseClient,
  db,
  eq,
  inArray,
  isNull,
  type SQL,
  sql,
} from "../../client"
import { conditionModel, triggerModel } from "../../schema"

const buildWhere = (input: {
  workspaceId: string
  folderId?: string | null
  name?: string
}) => {
  const conditions = [eq(triggerModel.workspaceId, input.workspaceId)]

  if (input.folderId !== undefined) {
    const folderId =
      input.folderId === null || input.folderId === "" ? null : input.folderId
    if (folderId === null) {
      conditions.push(isNull(triggerModel.folderId))
    } else {
      conditions.push(eq(triggerModel.folderId, folderId))
    }
  }

  if (input.name) {
    conditions.push(eq(triggerModel.name, input.name))
  }

  return and(...conditions)
}

/** Triggers named in one duplicate warning; more adds nothing a person can act on. */
const DUPLICATE_WARNING_LIMIT = 5

export const triggerRepository = {
  /**
   * Paginated trigger rows with their real `conditions` joined in, SQL-level
   * — shared by the public API's `GET /v1/triggers` and the builder's
   * triggers page, so both paginate identically instead of the builder
   * hand-rolling a second implementation.
   */
  async listPaginatedWithConditions(
    input: {
      workspaceId: string
      folderId?: string | null
      name?: string
      limit: number
      offset: number
    },
    tx: DatabaseClient = db,
  ) {
    const whereClause = buildWhere(input)

    const relationalFolderId =
      input.folderId === null || input.folderId === ""
        ? { isNull: true as const }
        : input.folderId

    const [rows, total] = await Promise.all([
      tx.query.triggerModel.findMany({
        where: {
          workspaceId: input.workspaceId,
          ...(input.folderId === undefined
            ? {}
            : { folderId: relationalFolderId }),
          ...(input.name ? { name: input.name } : {}),
        },
        with: { conditions: true },
        orderBy: { createdAt: "desc", id: "desc" },
        limit: input.limit,
        offset: input.offset,
      }),
      tx.$count(triggerModel, whereClause),
    ])

    return { rows, total }
  },

  async findWithConditions(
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

    const result = await tx.query.triggerModel.findFirst({
      where,
      with: {
        conditions: true,
      },
    })

    return result ?? null
  },

  /**
   * Active triggers of the workspace that listen to one of `events` and have a
   * `sendMetaCapiEvent` action for `metaEventName`: what an Auto send rule would
   * send twice. An event with `sourceIds` only matches a condition naming one of
   * them (a tag id, a contact info type); one without matches the event alone.
   */
  async listActiveSendingMetaCapiEvent(
    input: {
      workspaceId: string
      metaEventName: string
      events: { type: string; sourceIds?: string[] }[]
    },
    tx: DatabaseClient = db,
  ): Promise<{ id: string; name: string }[]> {
    // `inArray` with no ids matches nothing: an event naming no source matches no condition.
    const eventMatches: SQL[] = input.events.flatMap((event) => {
      const match = event.sourceIds
        ? and(
            eq(conditionModel.type, event.type),
            inArray(conditionModel.sourceId, event.sourceIds),
          )
        : eq(conditionModel.type, event.type)
      return match ? [match] : []
    })
    if (eventMatches.length === 0) {
      return []
    }
    return await tx
      .select({ id: triggerModel.id, name: triggerModel.name })
      .from(triggerModel)
      .where(
        and(
          eq(triggerModel.workspaceId, input.workspaceId),
          eq(triggerModel.active, true),
          sql`EXISTS (SELECT 1 FROM unnest(${triggerModel.actions}) AS action
            WHERE action->>'type' = 'sendMetaCapiEvent'
              AND COALESCE(action->>'eventName', 'LeadSubmitted') = ${input.metaEventName})`,
          sql`EXISTS (SELECT 1 FROM ${conditionModel}
            WHERE ${conditionModel.triggerId} = ${triggerModel.id}
              AND (${sql.join(eventMatches, sql` OR `)}))`,
        ),
      )
      .limit(DUPLICATE_WARNING_LIMIT)
  },
}
