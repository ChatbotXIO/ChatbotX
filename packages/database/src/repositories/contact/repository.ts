import {
  and,
  countWithRelationsFilter,
  countWithRelationsFilterCapped,
  type DatabaseClient,
  db,
  eq,
  inArray,
  isNull,
  type SQL,
  sql,
} from "../../client"
import { buildContactFilterMatchSQL } from "../../queries"
import type { ContactFilterCriteriaInput } from "../../queries/contact-filter/types"
import {
  contactInboxModel,
  contactModel,
  contactsToTagsModel,
  tagModel,
} from "../../schema"
import type { ContactCustomFieldModel, ContactModel } from "../../types"
import { userColumnsWithoutSecrets } from "../user/columns"
import { buildContactListWhere, resolveContactOrderBy } from "./list-where"
import { phoneAutoFillableSql } from "./phone-fill"
import { markContactTagsChanged } from "./tags-changed"

/** What a contact-export page loads besides the contact row itself. */
export type ContactExportRelations = {
  customFieldIds: string[]
  tagIds: string[]
  contactInboxes: "none" | "earliest" | "all"
}

/** A contact-export row; a relation is absent when no column needs it. */
export type ContactExportRow = ContactModel & {
  contactCustomFields?: Pick<
    ContactCustomFieldModel,
    "customFieldId" | "value"
  >[]
  tags?: { id: string }[]
  contactInboxes?: {
    channel: string
    sourceId: string
    sourceUserId: string | null
  }[]
}

type ContactListInput = {
  where: Record<string, unknown>
  limit: number
  offset: number
  orderBy: Record<string, unknown>
}

/**
 * How an imported value meets an existing one: `fill` writes only where the
 * contact has nothing yet, `overwrite` lets the imported value win. In both
 * modes a missing imported value never clears what the contact has.
 */
export type ContactMergeMode = "fill" | "overwrite"

/** The `Contact` profile columns an import may write. */
export type ContactProfilePatch = Partial<
  Pick<
    ContactModel,
    | "firstName"
    | "lastName"
    | "displayName"
    | "gender"
    | "phoneNumber"
    | "email"
    | "avatar"
    | "locale"
    | "timezone"
    | "ref"
    | "country"
    | "state"
    | "city"
    | "location"
  >
>

type MergeableColumn = {
  column: keyof ContactProfilePatch
  /** SQL type of the VALUES column, so a NULL-only column still types. */
  cast: string
  /** Text columns also count `''` as empty for `fill`. */
  isText: boolean
}

/** One entry per mergeable column: the single source for the merge SQL. */
const MERGEABLE_CONTACT_COLUMNS: readonly MergeableColumn[] = [
  { column: "firstName", cast: "text", isText: true },
  { column: "lastName", cast: "text", isText: true },
  { column: "displayName", cast: "text", isText: true },
  { column: "gender", cast: '"gender"', isText: false },
  { column: "phoneNumber", cast: "text", isText: true },
  { column: "email", cast: "text", isText: true },
  { column: "avatar", cast: "text", isText: true },
  { column: "locale", cast: "text", isText: true },
  { column: "timezone", cast: "text", isText: true },
  { column: "ref", cast: "text", isText: true },
  { column: "country", cast: "text", isText: true },
  { column: "state", cast: "text", isText: true },
  { column: "city", cast: "text", isText: true },
  { column: "location", cast: "jsonb", isText: false },
]

/**
 * The full name after a merge. Every UPDATE names "displayName" in its SET list
 * (the Contact name trigger then keeps what is written), so each mode spells
 * out who wins:
 * - `fill` never replaces a name already shown: the imported full name lands
 *   only on a contact with no name at all.
 * - `overwrite` writes the imported full name with its parts; without one, a
 *   changed first or last name drops the stored full name, as it would if
 *   "displayName" were not named.
 */
const mergedDisplayNameSql = (mode: ContactMergeMode) => {
  if (mode === "fill") {
    return sql`CASE WHEN t."displayName" IS NULL
      AND (t."firstName" IS NULL OR t."firstName" = '')
      AND (t."lastName" IS NULL OR t."lastName" = '')
      THEN u."displayName" ELSE t."displayName" END`
  }
  return sql`CASE WHEN u."displayName" IS NOT NULL THEN u."displayName"
    WHEN (COALESCE(u."firstName", t."firstName"), COALESCE(u."lastName", t."lastName"))
      IS DISTINCT FROM (t."firstName", t."lastName") THEN NULL
    ELSE t."displayName" END`
}

const mergedValueSql = (spec: MergeableColumn, mode: ContactMergeMode): SQL => {
  if (spec.column === "displayName") {
    return mergedDisplayNameSql(mode)
  }
  const current = sql.raw(`t."${spec.column}"`)
  const isPhone = spec.column === "phoneNumber"
  // A blank incoming phone is absent, never a clear.
  const incoming = isPhone
    ? sql`NULLIF(btrim(u."phoneNumber"), '')`
    : sql.raw(`u."${spec.column}"`)
  const isEmpty = spec.isText
    ? sql`(${current} IS NULL OR ${current} = '')`
    : sql`${current} IS NULL`
  const merged =
    mode === "overwrite"
      ? sql`COALESCE(${incoming}, ${current})`
      : sql`CASE WHEN ${isEmpty} THEN COALESCE(${incoming}, ${current}) ELSE ${current} END`
  if (!isPhone) {
    return merged
  }
  // An empty phone is filled only by the shared rule (a phone cleared on
  // purpose stays empty); other columns still merge.
  return sql`CASE WHEN ${isEmpty} AND NOT ${phoneAutoFillableSql("t")} THEN ${current} ELSE ${merged} END`
}

const incomingValueSql = (
  spec: MergeableColumn,
  patch: ContactProfilePatch,
) => {
  const value = patch[spec.column]
  const bound =
    spec.column === "location" && value != null ? JSON.stringify(value) : value
  return sql`${bound ?? null}::${sql.raw(spec.cast)}`
}

const PUBLIC_CONTACT_RELATIONS = {
  tags: true,
  contactCustomFields: true,
  contactInboxes: { with: { inbox: true }, orderBy: { id: "asc" } },
  conversation: {
    with: {
      assignedUser: { columns: userColumnsWithoutSecrets },
      assignedInboxTeam: true,
    },
  },
} as const

/** Result of `contactRepository.linkTags`. */
export type LinkedContactTags = {
  /** Contacts that gained at least one tag link. */
  contactIds: string[]
  /** Pairs newly linked. */
  linked: number
}

/**
 * The SET of a fill-if-empty write: the phone only where `phoneAutoFillableSql`
 * allows it, the email only where it is NULL. The `::text` casts are load-bearing.
 */
const enrichSetSql = (props: {
  phoneNumber?: string
  email?: string
}): SQL => sql`
  "phoneNumber" = CASE
    WHEN ${phoneAutoFillableSql("Contact")}
      THEN COALESCE("phoneNumber", ${props.phoneNumber ?? null}::text)
    ELSE "phoneNumber"
  END,
  "email"       = COALESCE("email",       ${props.email ?? null}::text)`

/** The row is touched only when a given value would fill something. */
const enrichGuardSql = (props: {
  phoneNumber?: string
  email?: string
}): SQL => sql`(
  (
    ${props.phoneNumber ?? null}::text IS NOT NULL
    AND ${phoneAutoFillableSql("Contact")}
  )
  OR (${props.email ?? null}::text IS NOT NULL AND "email" IS NULL)
)`

export const contactRepository = {
  buildListWhere: buildContactListWhere,
  /**
   * The ids of the contacts a keyword names, through the contacts list's own
   * keyword search (so the two never disagree), ids only. Read `limit` to bound
   * it; the caller asks for one more than it can use to know there were more.
   */
  async findIdsByKeyword(
    input: {
      workspaceId: string
      keyword: string
      includeEmailAndPhone: boolean
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const rows = await tx.query.contactModel.findMany({
      where: buildContactListWhere({
        workspaceId: input.workspaceId,
        keyword: input.keyword,
        includeEmailAndPhone: input.includeEmailAndPhone,
      }),
      columns: { id: true },
      limit: input.limit,
    })
    return rows.map(({ id }) => id)
  },
  resolveOrderBy: resolveContactOrderBy,
  findIdByIdentityWhere(
    input: {
      workspaceId: string
      id?: string
      email?: string
      phoneNumber?: string
    },
    tx: DatabaseClient = db,
  ) {
    return tx.query.contactModel
      .findFirst({ where: input, columns: { id: true } })
      .then((contact) => contact ?? null)
  },
  /**
   * The contacts of the workspace named by any of these ids, emails or phone
   * numbers, in one query: the bulk form of `findIdByIdentityWhere`. Carries the
   * email and phone so a caller can match rows back to identifiers.
   */
  async listByIdentities(
    input: {
      workspaceId: string
      ids: string[]
      emails: string[]
      phoneNumbers: string[]
    },
    tx: DatabaseClient = db,
  ) {
    const matches = [
      input.ids.length > 0 ? { id: { in: input.ids } } : undefined,
      input.emails.length > 0 ? { email: { in: input.emails } } : undefined,
      input.phoneNumbers.length > 0
        ? { phoneNumber: { in: input.phoneNumbers } }
        : undefined,
    ].filter((match) => match !== undefined)
    if (matches.length === 0) {
      return []
    }
    return await tx.query.contactModel.findMany({
      where: { workspaceId: input.workspaceId, OR: matches },
      columns: { id: true, email: true, phoneNumber: true },
      orderBy: { id: "asc" },
    })
  },
  findPublicById(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ) {
    return tx.query.contactModel.findFirst({
      where: input,
      with: PUBLIC_CONTACT_RELATIONS,
    })
  },
  // Back-compat for the deprecated `contacts.findByCustomField` alias — use
  // `contacts.list` with a `contactFilter` instead.
  async listPublicByCustomField(
    input: {
      where: Record<string, unknown>
      limit: number
      orderBy: Record<string, unknown>
    },
    tx: DatabaseClient = db,
  ) {
    const { where, limit, orderBy } = input
    const data = await tx.query.contactModel.findMany({
      where,
      limit,
      orderBy,
      with: PUBLIC_CONTACT_RELATIONS,
    })
    return { data }
  },
  listWithRelations(input: ContactListInput, tx: DatabaseClient = db) {
    return tx.query.contactModel.findMany({
      ...input,
      with: PUBLIC_CONTACT_RELATIONS,
    })
  },
  listWithInboxesAndConversation(
    input: ContactListInput,
    tx: DatabaseClient = db,
  ) {
    return tx.query.contactModel.findMany({
      ...input,
      with: {
        contactInboxes: { with: { inbox: true } },
        conversation: {
          with: {
            assignedUser: { columns: userColumnsWithoutSecrets },
            assignedInboxTeam: true,
          },
        },
      },
    })
  },
  listTableRows(input: ContactListInput, tx: DatabaseClient = db) {
    return tx.query.contactModel.findMany({
      ...input,
      columns: {
        id: true,
        fullName: true,
        // Shown in place of a missing name; masked by the caller per scope.
        email: true,
        phoneNumber: true,
        avatar: true,
        createdAt: true,
      },
      with: {
        contactInboxes: {
          columns: {
            channel: true,
            source: true,
            contactLastReadAt: true,
            lastMessageAt: true,
          },
          // The Page a customer chats on (the customer search of Send event).
          with: { inbox: { columns: { name: true } } },
        },
        conversation: {
          columns: { id: true },
          with: {
            assignedUser: {
              columns: { name: true, email: true },
            },
          },
        },
      },
    })
  },
  findDetailById(
    input: { workspaceId: string; id: string },
    tx: DatabaseClient = db,
  ) {
    return tx.query.contactModel.findFirst({
      where: input,
      with: {
        tags: true,
        contactCustomFields: { with: { customField: true } },
        conversation: true,
        // Every inbox row, read once: the avatar resolver and the live
        // profile overlay both work from it, so neither loads them again.
        contactInboxes: { orderBy: { id: "asc" } },
      },
    })
  },
  count(input: { client?: DatabaseClient; where: Record<string, unknown> }) {
    return countWithRelationsFilter({
      ...input,
      table: contactModel,
      tsName: "contactModel",
    })
  },
  countCapped(input: {
    client?: DatabaseClient
    where: Record<string, unknown>
    cap: number
  }) {
    return countWithRelationsFilterCapped({
      ...input,
      table: contactModel,
      tsName: "contactModel",
    })
  },
  /**
   * The subset of `contactIds` (one scan page of at most a few thousand) that
   * match the filter. A PK probe per id plus the filter's own EXISTS probes, so
   * a broadcast audience scan costs O(audience) instead of re-running the
   * whole filter for every chunk.
   */
  async findIdsMatchingFilter(
    input: {
      workspaceId: string
      contactIds: string[]
      contactFilter: ContactFilterCriteriaInput
    },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    if (input.contactIds.length === 0) {
      return []
    }
    const rows = await tx
      .select({ id: contactModel.id })
      .from(contactModel)
      .where(
        and(
          eq(contactModel.workspaceId, input.workspaceId),
          inArray(contactModel.id, input.contactIds),
          buildContactFilterMatchSQL({
            workspaceId: input.workspaceId,
            contactFilter: input.contactFilter,
          }),
        ),
      )
    return rows.map((row) => row.id)
  },
  async sumTotalContactsFromInboxStats(
    workspaceId: string,
    tx: DatabaseClient = db,
  ) {
    const inboxes = await tx.query.inboxModel.findMany({
      where: { workspaceId },
      with: { contactStats: true },
    })
    return inboxes.reduce(
      (total, inbox) => total + (inbox.contactStats?.totalContacts ?? 0),
      0,
    )
  },
  /**
   * Fills a phone the contact never had, from its channel identity, in one
   * guarded UPDATE (`phoneAutoFillableSql`: NULL, never cleared, no phone
   * capture). Returns the row, or nothing when the guard missed.
   */
  async fillEmptyPhone(
    props: { workspaceId: string; id: string; phoneNumber: string },
    tx: DatabaseClient = db,
  ): Promise<ContactModel | undefined> {
    const [updated] = await tx
      .update(contactModel)
      .set({ phoneNumber: props.phoneNumber })
      .where(
        and(
          eq(contactModel.id, props.id),
          eq(contactModel.workspaceId, props.workspaceId),
          phoneAutoFillableSql("Contact"),
        ),
      )
      .returning()
    return updated
  },
  /**
   * Fill `Contact.phoneNumber` / `Contact.email` only when currently NULL (and
   * the phone only by the shared `phoneAutoFillableSql` rule) —
   * moved VERBATIM from `bulk-historical-import.ts`'s contact-enrichment
   * transaction. The double-`::text` cast and the compound `WHERE` guard are
   * load-bearing; do not simplify (`enrichSetSql` / `enrichGuardSql` hold them
   * for both writers).
   *
   * @returns whether a row was changed (a value already set, or none given,
   * changes nothing).
   */
  async enrichIfNull(
    props: {
      contactId: string
      phoneNumber?: string
      email?: string
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const { contactId, phoneNumber, email } = props
    return await tx.transaction(async (innerTx) => {
      const result = await innerTx.execute<{ id: string }>(sql`
        UPDATE "Contact" SET
          ${enrichSetSql({ phoneNumber, email })}
        WHERE "id" = ${contactId}
          AND ${enrichGuardSql({ phoneNumber, email })}
        RETURNING "id"
      `)
      return result.rows.length > 0
    })
  },
  /**
   * The same fill as `enrichIfNull`, for a caller that holds a contact INBOX
   * (the Automatic Customer Scan), in one statement: the contact is resolved
   * FROM the `ContactInbox` row, which must belong to this inbox, carry this
   * `sourceId` (the conversation's participant) and whose contact must belong to
   * this workspace, so a foreign or mixed-up id writes nothing. The
   * contact row is locked, and the answer says which fields this call actually
   * filled (a field already set, a phone that may not be auto-filled, or a value
   * not given are `false`).
   */
  async enrichIfNullForContactInbox(
    props: {
      workspaceId: string
      inboxId: string
      contactInboxId: string
      sourceId: string
      phoneNumber?: string
      email?: string
    },
    tx: DatabaseClient = db,
  ): Promise<{
    /** The contact that was written; `null` when nothing was written. */
    contactId: string | null
    phoneNumber: boolean
    email: boolean
  }> {
    const {
      workspaceId,
      inboxId,
      contactInboxId,
      sourceId,
      phoneNumber,
      email,
    } = props
    const result = await tx.execute<{
      contactId: string
      phoneFilled: boolean
      emailFilled: boolean
    }>(
      sql`
        WITH target AS (
          SELECT "Contact"."id" AS "contactId",
            ${phoneAutoFillableSql("Contact")} AS "phoneFillable",
            "Contact"."email" IS NULL AS "emailFillable"
          FROM "Contact"
          JOIN "ContactInbox" ci ON ci."contactId" = "Contact"."id"
          WHERE ci."id" = ${contactInboxId}
            AND ci."inboxId" = ${inboxId}
            AND ci."sourceId" = ${sourceId}
            AND "Contact"."workspaceId" = ${workspaceId}
          FOR UPDATE OF "Contact"
        )
        UPDATE "Contact" SET
          ${enrichSetSql({ phoneNumber, email })}
        FROM target
        WHERE "Contact"."id" = target."contactId"
          AND ${enrichGuardSql({ phoneNumber, email })}
        RETURNING
          target."contactId" AS "contactId",
          (${phoneNumber ?? null}::text IS NOT NULL AND target."phoneFillable") AS "phoneFilled",
          (${email ?? null}::text IS NOT NULL AND target."emailFillable") AS "emailFilled"
      `,
    )
    const row = result.rows[0]
    return {
      contactId: row?.contactId ?? null,
      phoneNumber: Boolean(row?.phoneFilled),
      email: Boolean(row?.emailFilled),
    }
  },
  /**
   * Which of these contact inboxes still lack a phone or an email, in one query:
   * the fields a history read may fill. A phone counts only when
   * `phoneAutoFillableSql` allows the fill (the writer's own rule), an email when
   * it is NULL. Scoped by workspace (through the contact) and inbox, so an id of
   * another inbox or workspace is simply absent from the result.
   */
  async findEnrichableContactInfo(
    props: { workspaceId: string; inboxId: string; contactInboxIds: string[] },
    tx: DatabaseClient = db,
  ): Promise<
    Array<{ contactInboxId: string; phoneNumber: boolean; email: boolean }>
  > {
    if (props.contactInboxIds.length === 0) {
      return []
    }
    return await tx
      .select({
        contactInboxId: contactInboxModel.id,
        phoneNumber: sql<boolean>`${phoneAutoFillableSql("Contact")}`,
        email: sql<boolean>`${contactModel.email} IS NULL`,
      })
      .from(contactInboxModel)
      .innerJoin(contactModel, eq(contactModel.id, contactInboxModel.contactId))
      .where(
        and(
          eq(contactModel.workspaceId, props.workspaceId),
          eq(contactInboxModel.inboxId, props.inboxId),
          inArray(contactInboxModel.id, props.contactInboxIds),
        ),
      )
  },
  /**
   * Move `Contact.createdAt` back to a known earlier time — one statement for
   * the whole batch. Backdate-only: Postgres LEAST never moves the column
   * forward, so replaying an overlapping coexist chunk is idempotent and a
   * genuinely older creation time is kept. Workspace-scoped in the WHERE so a
   * foreign contact id in the batch is a no-op rather than a cross-tenant write.
   *
   * Returns the ids whose `createdAt` actually moved. The `>` guard makes a
   * replayed or already-correct contact a zero-write, and surfacing that lets
   * the service skip cache invalidation for it.
   */
  async backdateCreatedAt(
    rows: { contactId: string; workspaceId: string; createdAt: Date }[],
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    if (rows.length === 0) {
      return []
    }
    const valueRows = rows.map(
      (row) => sql`(
        ${row.contactId}::int8,
        ${row.workspaceId}::int8,
        ${row.createdAt}::timestamptz
      )`,
    )
    const result = await tx.execute<{ id: string }>(sql`
      UPDATE "Contact" AS t
      SET "createdAt" = LEAST(t."createdAt", u.created_ts)
      FROM (VALUES ${sql.join(valueRows, sql`, `)}) AS u(id, workspace_id, created_ts)
      WHERE t."id" = u.id
        AND t."workspaceId" = u.workspace_id
        AND t."createdAt" > u.created_ts
      RETURNING t."id"
    `)
    return result.rows.map((row) => row.id)
  },
  /**
   * Atomically transition contacts to blocked, scoped to one workspace.
   *
   * The `isNull(blockedAt)` guard in the WHERE is load-bearing: callers use
   * the RETURNING set as the "really transitioned" list to decide which
   * analytics events to emit. A read-then-write would leave a TOCTOU window
   * that double-counts `contact_blocked`.
   */
  async blockManyIfNotBlocked(
    props: { workspaceId: string; ids: string[] },
    tx: DatabaseClient = db,
  ): Promise<{ id: string }[]> {
    if (props.ids.length === 0) {
      return []
    }
    return await tx
      .update(contactModel)
      .set({ blockedAt: new Date() })
      .where(
        and(
          eq(contactModel.workspaceId, props.workspaceId),
          inArray(contactModel.id, props.ids),
          isNull(contactModel.blockedAt),
        ),
      )
      .returning({ id: contactModel.id })
  },
  /**
   * Contact-export keyset page (`apps/worker/src/default/handlers/export-
   * contacts.ts`). Loads only what the selected columns render: each relation
   * is skipped when no column needs it, and narrowed to the selected custom
   * fields and tags otherwise. `where` is untouched, so a filter on a tag or a
   * custom field still matches whatever columns are exported.
   */
  async listForExportPage(
    input: {
      where: Record<string, unknown>
      limit: number
      relations: ContactExportRelations
    },
    tx: DatabaseClient = db,
  ): Promise<ContactExportRow[]> {
    const { customFieldIds, tagIds, contactInboxes } = input.relations
    return await tx.query.contactModel.findMany({
      where: input.where,
      with: {
        ...(customFieldIds.length > 0 && {
          contactCustomFields: {
            columns: { customFieldId: true, value: true },
            where: { customFieldId: { in: customFieldIds } },
          },
        }),
        ...(tagIds.length > 0 && {
          tags: { columns: { id: true }, where: { id: { in: tagIds } } },
        }),
        // The Contact Id column needs only the earliest row's sourceId; the
        // WhatsApp User ID column scans every row for one with a sourceUserId.
        ...(contactInboxes !== "none" && {
          contactInboxes: {
            columns: { channel: true, sourceId: true, sourceUserId: true },
            orderBy: { id: "asc" },
            ...(contactInboxes === "earliest" && { limit: 1 }),
          },
        }),
      },
      limit: input.limit,
      orderBy: { id: "asc" },
    })
  },

  /**
   * Merges imported profile values into existing contacts of one workspace
   * in a single `UPDATE … FROM (VALUES …)`, writing only the columns listed
   * in `MERGEABLE_CONTACT_COLUMNS`. Returns the ids of contacts that actually
   * changed. Emits nothing and never touches interaction timestamps.
   */
  async mergeProfiles(
    input: {
      workspaceId: string
      mode: ContactMergeMode
      rows: { contactId: string; patch: ContactProfilePatch }[]
    },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const rows = input.rows.filter((row) =>
      MERGEABLE_CONTACT_COLUMNS.some((spec) => row.patch[spec.column] != null),
    )
    if (rows.length === 0) {
      return []
    }
    const columnNames = sql.raw(
      [
        "id",
        ...MERGEABLE_CONTACT_COLUMNS.map((spec) => `"${spec.column}"`),
      ].join(", "),
    )
    const valueRows = rows.map(
      (row) =>
        sql`(${row.contactId}::int8, ${sql.join(
          MERGEABLE_CONTACT_COLUMNS.map((spec) =>
            incomingValueSql(spec, row.patch),
          ),
          sql`, `,
        )})`,
    )
    const assignments = sql.join(
      MERGEABLE_CONTACT_COLUMNS.map(
        (spec) =>
          sql`${sql.raw(`"${spec.column}"`)} = ${mergedValueSql(spec, input.mode)}`,
      ),
      sql`, `,
    )
    const changed = sql.join(
      MERGEABLE_CONTACT_COLUMNS.map(
        (spec) =>
          sql`${mergedValueSql(spec, input.mode)} IS DISTINCT FROM ${sql.raw(`t."${spec.column}"`)}`,
      ),
      sql` OR `,
    )
    const result = await tx.execute<{ id: string }>(sql`
      UPDATE "Contact" AS t
      SET ${assignments}, "updatedAt" = NOW()
      FROM (VALUES ${sql.join(valueRows, sql`, `)}) AS u(${columnNames})
      WHERE t."id" = u.id
        AND t."workspaceId" = ${input.workspaceId}::int8
        AND (${changed})
      RETURNING t."id"
    `)
    return result.rows.map((row) => String(row.id))
  },

  /**
   * The ids among `ids` that are contacts of `workspaceId`, locked
   * `FOR KEY SHARE` in id order until the caller's transaction commits. A
   * concurrent delete waits for the commit, so rows written for these
   * contacts in the same transaction cannot fail their foreign key; a
   * contact deleted before the lock is simply not returned.
   */
  async lockLiveIds(
    input: { workspaceId: string; ids: string[] },
    tx: DatabaseClient,
  ): Promise<Set<string>> {
    if (input.ids.length === 0) {
      return new Set()
    }
    const rows = await tx
      .select({ id: contactModel.id })
      .from(contactModel)
      .where(
        and(
          eq(contactModel.workspaceId, input.workspaceId),
          inArray(contactModel.id, [...new Set(input.ids)]),
        ),
      )
      .orderBy(contactModel.id)
      .for("key share")
    return new Set(rows.map((row) => row.id))
  },

  /**
   * Attaches tags to contacts without any tag event; already attached pairs
   * are left alone. Contacts are locked first (`lockLiveIds`), then the live
   * tags of `workspaceId` `FOR SHARE`: a soft delete is an `UPDATE`, so it
   * waits for this commit, and one committed first fails the re-checked
   * `deletedAt IS NULL`. Pairs of a deleted contact or tag are not linked.
   * Resolves how many pairs were newly linked and which contacts gained a tag
   * (so the caller can tell open inboxes after the commit).
   */
  async linkTags(
    input: {
      workspaceId: string
      pairs: { contactId: string; tagId: string }[]
    },
    tx: DatabaseClient = db,
  ): Promise<LinkedContactTags> {
    if (input.pairs.length === 0) {
      return { contactIds: [], linked: 0 }
    }
    return await tx.transaction(async (trx) => {
      const liveContacts = await contactRepository.lockLiveIds(
        {
          workspaceId: input.workspaceId,
          ids: input.pairs.map((pair) => pair.contactId),
        },
        trx,
      )
      const liveTags = await trx
        .select({ id: tagModel.id })
        .from(tagModel)
        .where(
          and(
            eq(tagModel.workspaceId, input.workspaceId),
            isNull(tagModel.deletedAt),
            inArray(tagModel.id, [
              ...new Set(input.pairs.map((pair) => pair.tagId)),
            ]),
          ),
        )
        .orderBy(tagModel.id)
        .for("share")
      const liveTagIds = new Set(liveTags.map((row) => row.id))
      const pairs = input.pairs.filter(
        (pair) =>
          liveContacts.has(pair.contactId) && liveTagIds.has(pair.tagId),
      )
      let linked = 0
      const changedContactIds = new Set<string>()
      for (
        let offset = 0;
        offset < pairs.length;
        offset += TAG_LINK_CHUNK_SIZE
      ) {
        const inserted = await trx
          .insert(contactsToTagsModel)
          .values(pairs.slice(offset, offset + TAG_LINK_CHUNK_SIZE))
          .onConflictDoNothing()
          .returning({ contactId: contactsToTagsModel.contactId })
        linked += inserted.length
        for (const row of inserted) {
          changedContactIds.add(row.contactId)
        }
      }
      await markContactTagsChanged([...changedContactIds], trx)
      return { contactIds: [...changedContactIds], linked }
    })
  },
}

/** Pairs per insert: two bind parameters each, far below Postgres' 65,535. */
const TAG_LINK_CHUNK_SIZE = 1000
