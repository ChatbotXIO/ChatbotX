import { sql } from "drizzle-orm"
import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import {
  contactSearchFold,
  contactSearchPhoneDigits,
} from "../contact-search-expressions"
import { genderTypes } from "../partials"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { workspaceModel } from "./workspace"

export const gender = pgEnum(
  "gender",
  genderTypes.options as [string, ...string[]],
)

/**
 * A name as an inbound webhook compares it: whitespace runs collapsed to one
 * space and trimmed, so `"John "` (a first name with an empty last name) and
 * `"John"` are the same name. Only ASCII whitespace counts — spelled out, because
 * `\s` depends on the database locale — and the webhook's extraction uses the
 * same set. The lookup and its index both use this.
 */
export const normalizedFullNameSql = (fullName: AnyPgColumn) =>
  sql`btrim(regexp_replace(${fullName}, '[ \\t\\n\\v\\f\\r]+', ' ', 'g'))`

export const contactModel = pgTable(
  "Contact",
  {
    ...sharedColumns,
    avatar: text(),
    phoneNumber: text(),
    email: text(),
    emailVerified: boolean().default(false).notNull(),
    emailOptIn: boolean().default(true).notNull(),
    smsOptIn: boolean().default(false).notNull(),
    firstName: text(),
    lastName: text(),
    /**
     * The full name exactly as the channel or a member gave it. Null when only
     * first/last are known; internal, the API exposes it through `fullName`.
     */
    displayName: text(),
    /**
     * What every reader shows: `displayName` when set, else first + last. A
     * plain column kept by the "Contact_1_mark_display_name" and
     * "Contact_2_compute_full_name" triggers (migration
     * `contact_full_name_display_name`), which replace any value an insert or
     * update sends. Never write it; write `displayName`, or the parts.
     */
    fullName: text(),
    gender: gender(),
    lastReadAt: timestamp(timestampConfig),
    ref: text(),
    country: text(),
    state: text(),
    city: text(),
    location: jsonb().$type<{
      latitude: number
      longitude: number
    }>(),
    locale: text(),
    timezone: text(),
    subscribedAt: timestamp(timestampConfig),
    broadcastSubscribedAt: timestamp(timestampConfig),
    blockedAt: timestamp(timestampConfig),
    totalTagged: integer().notNull().default(0),
    totalNewTagged: integer().notNull().default(0),
    /** Last time a tag was attached to or detached from the contact; null = never since tracking began. */
    tagsChangedAt: timestamp(timestampConfig),
    /**
     * Set when a member, the API, a flow unset or an erasure request cleared the
     * phone on purpose. While set, no automatic writer (identity fill, phone
     * adoption, history enrichment, Contact Sync, the backfill) may fill the
     * phone again; a member/API non-empty phone clears it. Null = never cleared
     * on purpose (or cleared before this marker existed).
     */
    phoneNumberClearedAt: timestamp(timestampConfig),
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
  },
  (table) => [
    index("idx_contact_broadcast_subscribed_at").on(
      table.broadcastSubscribedAt,
    ),
    index("idx_contact_workspace_created_at").on(
      table.workspaceId,
      table.createdAt,
    ),
    // Covers the identifier→id equality lookup used by
    // `packages/business/src/contact/utils.ts#parseContactIdentifier` for
    // the public API's `identifier: "email:..."/"phone:..."` syntax —
    // previously only the GIN trigram indexes existed, which are built for
    // substring/similarity search, not exact-match lookups.
    index("idx_contact_workspace_email").on(table.workspaceId, table.email),
    index("idx_contact_workspace_phone_number").on(
      table.workspaceId,
      table.phoneNumber,
    ),
    // Exact full-name lookup of an inbound webhook that identifies a contact by
    // name (`ContactInbox` is joined on the inbox, this narrows the candidates).
    // Indexed by digest: a name can be arbitrarily long, and a B-tree entry
    // over 2.7 KB would fail the write that stored it.
    index("idx_contact_workspace_full_name_md5").on(
      table.workspaceId,
      sql`md5(${normalizedFullNameSql(table.fullName)})`,
    ),
    // "Updated" date filter: contacts whose tags changed in a range, joined to
    // their conversations. Range lookup only.
    index("Contact_workspaceId_tagsChangedAt_id_idx").on(
      table.workspaceId,
      table.tagsChangedAt,
      table.id,
    ),
    index("Contact_email_trgm_idx").using(
      "gin",
      table.email.op("gin_trgm_ops"),
    ),
    index("Contact_phoneNumber_trgm_idx").using(
      "gin",
      table.phoneNumber.op("gin_trgm_ops"),
    ),
    // Keyword search of the Contacts list, the Inbox list and the export
    // (`buildSmartKeywordWhere`): names compared accent- and case-insensitively,
    // phones by their digits. The query repeats these expressions verbatim; see
    // `contact-search-expressions.ts`.
    index("Contact_name_phone_trgm_idx").using(
      "gin",
      sql`${contactSearchFold(table.firstName)} gin_trgm_ops`,
      sql`${contactSearchFold(table.lastName)} gin_trgm_ops`,
      sql`${contactSearchFold(table.displayName)} gin_trgm_ops`,
      sql`${contactSearchPhoneDigits(table.phoneNumber)} gin_trgm_ops`,
    ),
  ],
)
