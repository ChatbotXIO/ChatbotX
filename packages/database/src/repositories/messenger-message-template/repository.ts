import { alias } from "drizzle-orm/pg-core"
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
  type ContentSet,
  type ContentSetCoverage,
  type ContentSetCoverageFilter,
  channelTypes,
  inboxStatuses,
  type MessengerTemplateStatus,
} from "../../partials"
import {
  inboxModel,
  integrationMessengerModel,
  messengerMessageTemplateModel,
} from "../../schema"

const copyColumns = {
  id: messengerMessageTemplateModel.id,
  name: messengerMessageTemplateModel.name,
  language: messengerMessageTemplateModel.language,
  status: messengerMessageTemplateModel.status,
  parameterFormat: messengerMessageTemplateModel.parameterFormat,
  components: messengerMessageTemplateModel.components,
  contentSets: messengerMessageTemplateModel.contentSets,
  integrationMessengerId: messengerMessageTemplateModel.integrationMessengerId,
  pageName: integrationMessengerModel.name,
}

/** One template of a Page in the Content sets list, with its group's coverage. */
export type MessengerTemplateOverviewRow = {
  id: string
  name: string
  language: string
  status: string
  parameterFormat: string
  components: unknown
  /** Pages (this one included) whose copy has the same name, language and signature. */
  pages: number
  /** Of those Pages, how many have at least one set. */
  filled: number
  /** The one coverage rule: none, partial (some Pages) or full. */
  coverage: ContentSetCoverage
  /** The template has a field to fill. */
  fillable: boolean
  /** Another copy with the same name and language has a different signature. */
  otherVersions: boolean
  /**
   * The distinct sets stored on the group's copies (same set value once), in
   * copy order. Bounded by the page's groups x the distinct sets of a group
   * (at most MAX_CONTENT_SETS per copy, and only values that differ count).
   */
  groupSets: ContentSet[]
}

/**
 * The key a copy is grouped by: its signature, or, while the signature is not
 * yet backfilled (NULL), the copy's own id, so an unknown copy counts only as
 * itself and never merges with another copy that may have other fields.
 */
const copyKey = (alias: string) =>
  sql.raw(
    `coalesce(${alias}."parameterSignature", 'unknown:' || ${alias}.id::text)`,
  )

/**
 * The Page's templates with their group's coverage, as one query: the groups
 * are counted in SQL by (name, language, signature), restricted to the names
 * the Page has, so the cost follows the Page's templates and the workspace's
 * copies of just those names, never a row cap.
 */
const overviewRows = (input: {
  workspaceId: string
  integrationMessengerId: string
}) => sql`
  WITH own AS (
    SELECT t.id, t.name, t.language, t.status, t."parameterFormat", t.components,
           t."parameterSignature" AS sig,
           ${copyKey("t")} AS key
    FROM "MessengerMessageTemplate" t
    JOIN "IntegrationMessenger" p ON p.id = t."integrationMessengerId"
    WHERE p."workspaceId" = ${input.workspaceId}
      AND t."integrationMessengerId" = ${input.integrationMessengerId}
  ), grp AS (
    SELECT c.name, c.language, ${copyKey("c")} AS key,
           count(*)::int AS pages,
           (count(*) FILTER (WHERE c."contentSets" IS NOT NULL))::int AS filled
    FROM "MessengerMessageTemplate" c
    JOIN "IntegrationMessenger" cp ON cp.id = c."integrationMessengerId"
    WHERE cp."workspaceId" = ${input.workspaceId}
      AND EXISTS (
        SELECT 1 FROM own o WHERE o.name = c.name AND o.language = c.language
      )
    GROUP BY c.name, c.language, ${copyKey("c")}
  ), overview AS (
    SELECT o.id, o.name, o.language, o.status, o."parameterFormat", o.components,
           o.key,
           g.pages, g.filled,
           CASE
             WHEN g.filled = 0 THEN 'none'
             WHEN g.filled >= g.pages THEN 'full'
             ELSE 'partial'
           END AS coverage,
           (o.sig IS NOT NULL AND jsonb_array_length((o.sig::jsonb) -> 1) > 0)
             AS fillable,
           EXISTS (
             SELECT 1 FROM grp g2
             WHERE g2.name = o.name AND g2.language = o.language
               AND g2.key <> o.key
           ) AS "otherVersions"
    FROM own o
    JOIN grp g ON g.name = o.name AND g.language = o.language
      AND g.key = o.key
  )`

/** The chip and search conditions over `overview`, shared by the count and the page. */
const overviewMatch = (input: {
  filter: ContentSetCoverageFilter
  searchPattern?: string
}) => sql`
  (${input.filter} = 'all' OR (fillable AND coverage = ${input.filter}))
  AND (
    ${input.searchPattern ?? null}::text IS NULL
    OR name ILIKE ${input.searchPattern ?? null}
    OR (jsonb_path_query_first(components, '$[*] ? (@.type like_regex "^body$" flag "i").text') #>> '{}')
         ILIKE ${input.searchPattern ?? null}
  )`

export const messengerMessageTemplateRepository = {
  /**
   * The workspace's copies of these templates (name + language pairs) on its
   * connected Messenger Pages, in one query: each with its Page (`inboxId`),
   * name, language and sets. Only templates in `status` are returned. `limit` bounds
   * the read; ask for one more than the most you accept to detect an overflow.
   */
  async listOnConnectedPages(
    input: {
      workspaceId: string
      templates: readonly { name: string; language: string }[]
      status: MessengerTemplateStatus
      limit: number
    },
    tx: DatabaseClient = db,
  ) {
    if (input.templates.length === 0) {
      return []
    }
    return await tx
      .select({
        inboxId: integrationMessengerModel.inboxId,
        templateId: messengerMessageTemplateModel.id,
        name: messengerMessageTemplateModel.name,
        language: messengerMessageTemplateModel.language,
        contentSets: messengerMessageTemplateModel.contentSets,
      })
      .from(messengerMessageTemplateModel)
      .innerJoin(
        integrationMessengerModel,
        eq(
          messengerMessageTemplateModel.integrationMessengerId,
          integrationMessengerModel.id,
        ),
      )
      .innerJoin(
        inboxModel,
        eq(integrationMessengerModel.inboxId, inboxModel.id),
      )
      .where(
        and(
          eq(integrationMessengerModel.workspaceId, input.workspaceId),
          eq(inboxModel.workspaceId, input.workspaceId),
          eq(inboxModel.channel, channelTypes.enum.messenger),
          eq(inboxModel.status, inboxStatuses.enum.connected),
          eq(messengerMessageTemplateModel.status, input.status),
          or(
            ...input.templates.map((template) =>
              and(
                eq(messengerMessageTemplateModel.name, template.name),
                eq(messengerMessageTemplateModel.language, template.language),
              ),
            ),
          ),
        ),
      )
      .orderBy(messengerMessageTemplateModel.id)
      .limit(input.limit)
  },

  /**
   * Template ids for the Messenger page behind an inbox, used to filter flows
   * by their start-step template (`sendMessengerTemplateMessage`). Read-only
   * and workspace-scoped through the page; `status` narrows to one Meta review
   * status (e.g. `APPROVED`). An inbox that is not a Messenger page in this
   * workspace yields `[]`.
   */
  async listIdsByInbox(
    input: {
      workspaceId: string
      inboxId: string
      status?: MessengerTemplateStatus
    },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const rows = await tx
      .select({ id: messengerMessageTemplateModel.id })
      .from(messengerMessageTemplateModel)
      .innerJoin(
        integrationMessengerModel,
        eq(
          messengerMessageTemplateModel.integrationMessengerId,
          integrationMessengerModel.id,
        ),
      )
      .where(
        and(
          eq(integrationMessengerModel.inboxId, input.inboxId),
          eq(integrationMessengerModel.workspaceId, input.workspaceId),
          input.status
            ? eq(messengerMessageTemplateModel.status, input.status)
            : undefined,
        ),
      )
    return rows.map((row) => row.id)
  },
  /**
   * The template's Page copies in one query: every template of the workspace
   * with the same name and language as the template `id`, with each Page's name.
   * Empty when `id` is not a template of the workspace.
   */
  async listGroupOfTemplate(
    input: { workspaceId: string; id: string; limit: number },
    tx: DatabaseClient = db,
  ) {
    const anchor = alias(messengerMessageTemplateModel, "anchor")
    const anchorPage = alias(integrationMessengerModel, "anchorPage")
    return await tx
      .select(copyColumns)
      .from(messengerMessageTemplateModel)
      .innerJoin(
        anchor,
        and(
          eq(messengerMessageTemplateModel.name, anchor.name),
          eq(messengerMessageTemplateModel.language, anchor.language),
        ),
      )
      .innerJoin(anchorPage, eq(anchor.integrationMessengerId, anchorPage.id))
      .innerJoin(
        integrationMessengerModel,
        eq(
          messengerMessageTemplateModel.integrationMessengerId,
          integrationMessengerModel.id,
        ),
      )
      .where(
        and(
          eq(anchor.id, input.id),
          eq(anchorPage.workspaceId, input.workspaceId),
          eq(integrationMessengerModel.workspaceId, input.workspaceId),
        ),
      )
      .orderBy(messengerMessageTemplateModel.id)
      .limit(input.limit)
  },

  /**
   * Locks the workspace's templates with these ids until the transaction ends,
   * in id order so two writers over overlapping sets cannot deadlock. An id that
   * is not in the workspace is absent from the result.
   */
  async lockByIdsInWorkspace(
    input: { workspaceId: string; ids: string[] },
    tx: DatabaseClient,
  ) {
    if (input.ids.length === 0) {
      return []
    }
    return await tx
      .select(copyColumns)
      .from(messengerMessageTemplateModel)
      .innerJoin(
        integrationMessengerModel,
        eq(
          messengerMessageTemplateModel.integrationMessengerId,
          integrationMessengerModel.id,
        ),
      )
      .where(
        and(
          eq(integrationMessengerModel.workspaceId, input.workspaceId),
          inArray(messengerMessageTemplateModel.id, input.ids),
        ),
      )
      .orderBy(messengerMessageTemplateModel.id)
      .for("update", { of: messengerMessageTemplateModel })
  },

  /** Sets the status of one template of the workspace; false when it is not the workspace's. */
  async setStatusInWorkspace(input: {
    workspaceId: string
    id: string
    status: MessengerTemplateStatus
  }): Promise<boolean> {
    const updated = await db
      .update(messengerMessageTemplateModel)
      .set({ status: input.status })
      .where(
        and(
          eq(messengerMessageTemplateModel.id, input.id),
          inArray(
            messengerMessageTemplateModel.integrationMessengerId,
            db
              .select({ id: integrationMessengerModel.id })
              .from(integrationMessengerModel)
              .where(
                eq(integrationMessengerModel.workspaceId, input.workspaceId),
              ),
          ),
        ),
      )
      .returning({ id: messengerMessageTemplateModel.id })
    return updated.length > 0
  },

  /** Saves the same content sets on every given template in one statement; null clears them. */
  async setContentSets(
    input: { ids: string[]; contentSets: ContentSet[] | null },
    tx: DatabaseClient = db,
  ): Promise<void> {
    if (input.ids.length === 0) {
      return
    }
    await tx
      .update(messengerMessageTemplateModel)
      .set({ contentSets: input.contentSets })
      .where(inArray(messengerMessageTemplateModel.id, input.ids))
  },

  /**
   * One page of the Page's templates for the Content sets list, filtered by chip
   * and search in SQL, with the chip counts over the whole Page (not the
   * search) and how many templates match.
   */
  async listOverview(
    input: {
      workspaceId: string
      integrationMessengerId: string
      filter: ContentSetCoverageFilter
      /** An escaped `%text%` ILIKE pattern, or undefined for no search. */
      searchPattern?: string
      limit: number
      offset: number
    },
    tx: DatabaseClient = db,
  ): Promise<{
    rows: MessengerTemplateOverviewRow[]
    matching: number
    counts: Record<ContentSetCoverageFilter, number>
  }> {
    const { rows: counted } = await tx.execute<
      Record<ContentSetCoverageFilter | "matching", number>
    >(sql`
      ${overviewRows(input)}
      SELECT
        count(*)::int AS "all",
        (count(*) FILTER (WHERE fillable AND coverage = 'none'))::int AS "none",
        (count(*) FILTER (WHERE fillable AND coverage = 'partial'))::int AS "partial",
        (count(*) FILTER (WHERE fillable AND coverage = 'full'))::int AS "full",
        (count(*) FILTER (WHERE ${overviewMatch(input)}))::int AS "matching"
      FROM overview`)
    const { rows } = await tx.execute<MessengerTemplateOverviewRow>(sql`
      ${overviewRows(input)}, page AS (
        SELECT * FROM overview
        WHERE ${overviewMatch(input)}
        ORDER BY id DESC
        LIMIT ${input.limit} OFFSET ${input.offset}
      ), group_sets AS (
        SELECT p.id AS "templateId", e.value AS "set",
               min(c.id) AS "firstCopy", min(e.ord) AS "firstOrd"
        FROM page p
        JOIN "MessengerMessageTemplate" c
          ON c.name = p.name AND c.language = p.language
         AND ${copyKey("c")} = p.key
        JOIN "IntegrationMessenger" cp ON cp.id = c."integrationMessengerId"
         AND cp."workspaceId" = ${input.workspaceId}
        CROSS JOIN LATERAL jsonb_array_elements(c."contentSets")
          WITH ORDINALITY AS e(value, ord)
        GROUP BY p.id, e.value
      )
      SELECT p.id, p.name, p.language, p.status, p."parameterFormat", p.components,
             p.pages, p.filled, p.coverage, p.fillable, p."otherVersions",
             coalesce(
               (SELECT jsonb_agg(g."set" ORDER BY g."firstCopy", g."firstOrd")
                FROM group_sets g WHERE g."templateId" = p.id),
               '[]'::jsonb
             ) AS "groupSets"
      FROM page p
      ORDER BY p.id DESC`)
    const { matching, ...counts } = counted[0] ?? {
      all: 0,
      none: 0,
      partial: 0,
      full: 0,
      matching: 0,
    }
    return { rows, matching, counts }
  },
}
