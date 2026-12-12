import { createId } from "@chatbotx.io/utils"
import { and, asc, db, eq, gt, inArray, like, or, sql } from "../../client"
import {
  type ContactActivityTextReferenceType,
  contactActivityTextReferenceTypes,
} from "../../partials/contact-activity"
import { contactActivityTextReferenceModel } from "../../schema/contact-activity-text-reference"
import { escapeLikePattern } from "../../utils"

/** A page or campaign parameter the text dictionary holds for a workspace. */
export type ContactActivityTextValue = {
  referenceType: ContactActivityTextReferenceType
  value: string
}

export type ContactActivityTextReferenceRow = ContactActivityTextValue & {
  id: string
}

/**
 * The per-workspace dictionary of page and parameter text that
 * `ContactActivity.referenceId` stands for. Rows are only ever inserted, and
 * each call is one autocommit statement: it never joins or opens a
 * transaction, so a caller's transaction cannot hold one of its unique
 * entries.
 */
export const contactActivityTextReferenceRepository = {
  /**
   * The rows that exist for the values, by one indexed read (the unique key
   * starts `(workspaceId, referenceType, value)`). The two `IN` lists select
   * a superset of at most `types x values` pairs, so the exact pairs are
   * filtered here.
   */
  async findByValues(input: {
    values: ContactActivityTextValue[]
    workspaceId: string
  }): Promise<ContactActivityTextReferenceRow[]> {
    if (input.values.length === 0) {
      return []
    }
    const wanted = new Set(
      input.values.map(
        ({ referenceType, value }) => `${referenceType}:${value}`,
      ),
    )
    const rows = await db
      .select({
        id: contactActivityTextReferenceModel.id,
        referenceType: contactActivityTextReferenceModel.referenceType,
        value: contactActivityTextReferenceModel.value,
      })
      .from(contactActivityTextReferenceModel)
      .where(
        and(
          eq(contactActivityTextReferenceModel.workspaceId, input.workspaceId),
          inArray(
            contactActivityTextReferenceModel.referenceType,
            Array.from(new Set(input.values.map((item) => item.referenceType))),
          ),
          inArray(
            contactActivityTextReferenceModel.value,
            Array.from(new Set(input.values.map((item) => item.value))),
          ),
        ),
      )
    return rows.flatMap((row) => {
      // The table's CHECK keeps only text reference types, so this never drops one.
      const referenceType = contactActivityTextReferenceTypes.safeParse(
        row.referenceType,
      )
      return referenceType.success &&
        wanted.has(`${referenceType.data}:${row.value}`)
        ? [{ id: row.id, referenceType: referenceType.data, value: row.value }]
        : []
    })
  },

  /**
   * One page of the workspace's values of a type, by id ascending. `prefixes`
   * are anchored prefixes of the stored value (any of them matches), each
   * `LIKE 'prefix%'` with the user's wildcards escaped, which
   * `..._value_prefix_idx` (`text_pattern_ops`) can serve. The dictionary holds
   * at most 5000 rows per workspace, so ordering the matches by id is a small
   * sort; without prefixes the keyset rides `..._type_id_idx` and stops at
   * `limit`.
   */
  async list(input: {
    afterId?: string
    limit: number
    referenceType: ContactActivityTextReferenceType
    prefixes?: string[]
    workspaceId: string
  }): Promise<ContactActivityTextReferenceRow[]> {
    // An empty list of alternatives matches nothing (`or()` of none is no condition).
    if (input.prefixes?.length === 0) {
      return []
    }
    const rows = await db
      .select({
        id: contactActivityTextReferenceModel.id,
        referenceType: contactActivityTextReferenceModel.referenceType,
        value: contactActivityTextReferenceModel.value,
      })
      .from(contactActivityTextReferenceModel)
      .where(
        and(
          eq(contactActivityTextReferenceModel.workspaceId, input.workspaceId),
          eq(
            contactActivityTextReferenceModel.referenceType,
            input.referenceType,
          ),
          input.afterId
            ? gt(contactActivityTextReferenceModel.id, input.afterId)
            : undefined,
          input.prefixes
            ? or(
                ...input.prefixes.map((prefix) =>
                  like(
                    contactActivityTextReferenceModel.value,
                    `${escapeLikePattern(prefix)}%`,
                  ),
                ),
              )
            : undefined,
        ),
      )
      .orderBy(asc(contactActivityTextReferenceModel.id))
      .limit(input.limit)
    return rows.map((row) => ({
      id: row.id,
      referenceType: input.referenceType,
      value: row.value,
    }))
  },

  /** The workspace's values of a type for these ids; an id that is not one of them is left out. */
  async findByIds(input: {
    ids: string[]
    referenceType: ContactActivityTextReferenceType
    workspaceId: string
  }): Promise<ContactActivityTextReferenceRow[]> {
    if (input.ids.length === 0) {
      return []
    }
    const rows = await db
      .select({
        id: contactActivityTextReferenceModel.id,
        value: contactActivityTextReferenceModel.value,
      })
      .from(contactActivityTextReferenceModel)
      .where(
        and(
          eq(contactActivityTextReferenceModel.workspaceId, input.workspaceId),
          eq(
            contactActivityTextReferenceModel.referenceType,
            input.referenceType,
          ),
          inArray(contactActivityTextReferenceModel.id, input.ids),
        ),
      )
    return rows.map((row) => ({
      id: row.id,
      referenceType: input.referenceType,
      value: row.value,
    }))
  },

  /**
   * The workspace's row count, stopped at `limit` rows: served by the primary
   * key, so a workspace with millions of rows would not make it slower.
   */
  async countUpTo(input: {
    limit: number
    workspaceId: string
  }): Promise<number> {
    const result = await db.execute<{ count: number }>(sql`
      SELECT count(*)::int AS "count"
      FROM (
        SELECT 1
        FROM "ContactActivityTextReference"
        WHERE "workspaceId" = ${input.workspaceId}::bigint
        LIMIT ${input.limit}
      ) AS "capped"
    `)
    return result.rows[0]?.count ?? 0
  },

  /**
   * Inserts the values and returns only the rows this call created: a value a
   * concurrent request inserted first conflicts on the unique key and is left
   * out, so the caller re-reads it. The `Workspace` row is read `FOR KEY SHARE`
   * in the same statement, the purge fence every FK-less child write takes: a
   * workspace being purged inserts nothing, and a purge starting now waits for
   * this statement to commit. No explicit transaction or advisory lock.
   */
  async insertIgnoringConflicts(input: {
    values: ContactActivityTextValue[]
    workspaceId: string
  }): Promise<ContactActivityTextReferenceRow[]> {
    if (input.values.length === 0) {
      return []
    }
    const tuples = sql.join(
      input.values.map(
        ({ referenceType, value }) =>
          sql`(${createId()}::bigint, ${referenceType}::"contactActivityReferenceType", ${value}::text)`,
      ),
      sql`, `,
    )
    const result = await db.execute<ContactActivityTextReferenceRow>(sql`
      WITH "fence" AS (
        SELECT 1
        FROM "Workspace"
        WHERE "id" = ${input.workspaceId}::bigint
          AND "purgeStartedAt" IS NULL
        FOR KEY SHARE
      )
      INSERT INTO "ContactActivityTextReference"
        ("workspaceId", "id", "referenceType", "value")
      SELECT ${input.workspaceId}::bigint, "v"."id", "v"."referenceType", "v"."value"
      FROM (VALUES ${tuples}) AS "v"("id", "referenceType", "value"), "fence"
      ON CONFLICT ("workspaceId", "referenceType", "value") DO NOTHING
      RETURNING "id"::text AS "id", "referenceType", "value"
    `)
    return result.rows
  },
}
