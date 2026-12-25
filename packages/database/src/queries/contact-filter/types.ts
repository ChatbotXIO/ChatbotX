import type { AnyColumn, SQL } from "drizzle-orm"

export type ContactFilterConditionInput = {
  field: string
  operator: string
  value?: unknown
  /** Present for dynamic custom-field conditions (`field === "customField"`). */
  customFieldId?: string
  /** Precise custom-field type (`date` | `datetime`) driving temporal semantics. */
  customFieldType?: string
  /** Present for dynamic bot-field conditions (`field === "botField"`). */
  botFieldId?: string
  /** Precise bot-field type (`date` | `datetime`) driving temporal semantics. */
  botFieldType?: string
  /** Form/value-input type of the custom/bot field, used to cast the text value. */
  valueType?: string
  /** Present for dynamic coupon-topic conditions (`field === "couponTopic"`). */
  topicId?: string
  /** Present for "Gamification scores" conditions (`field === "leaderboardScore"`). */
  leaderboardId?: string
  /** Present for `field === "pipelineItem"` conditions: exists | status | stage | priority. */
  attribute?: string
  /** Present for `field === "pipelineItem"` conditions; `null` = any pipeline. */
  pipelineId?: string | null
  /**
   * Present for an exact `field === "clickedAd"` condition (one ad of one
   * network in a time range); validated by `clickedAdSelectorSchema`.
   */
  adClick?: unknown
  /** Present for `field === "ctwaRetarget"` conditions. */
  segment?: string
  /** Present for `field === "ctwaRetarget"` conditions. */
  adId?: string
  /** Present for `field === "ctwaRetarget"` conditions — scopes the segment to one WhatsApp integration. */
  integrationWhatsappId?: string
  /**
   * Present for `field === "ctwaRetarget"` conditions — optionally narrows
   * the segment to one channel (`whatsapp` | `messenger` | `instagram`).
   * Omitted keeps the pre-existing WhatsApp-only (`ctwaClid`-keyed) behavior
   * for backward compatibility with saved filters.
   */
  channel?: string
  /** Present for `field === "ctwaRetarget"` conditions (`YYYY-MM-DD`). */
  since?: string
  /** Present for `field === "ctwaRetarget"` conditions (`YYYY-MM-DD`). */
  until?: string
}

/**
 * `conditions` is typed `unknown[]` because the builder's Zod schema uses a
 * discriminated union with a `@ts-expect-error`, which degrades its inferred
 * element type. Each entry is validated by Zod at the request boundary, so it
 * is safely narrowed to {@link ContactFilterConditionInput} inside this module.
 */
export type ContactFilterCriteriaInput = {
  operator: "and" | "or"
  conditions: unknown[]
  /**
   * IANA timezone used to interpret naive date/datetime condition values (the
   * browser's local zone, captured at build/save time). Defaults to UTC when
   * absent or unrecognized. See {@link ./timezone.resolveFilterTimezone}.
   */
  timezone?: string
  /**
   * IANA zone `isWithinWorkingHours` is evaluated in (the workspace timezone,
   * resolved by the caller). Defaults to UTC.
   */
  workingHoursTimezone?: string
}

export type ContactWhere = Record<string, unknown>

export type ContactWhereInput = {
  workspaceId: string
  contactFilter?: ContactFilterCriteriaInput
} & (
  | { keyword?: null; includeEmailAndPhone?: never }
  // A keyword search must say whether it may match email and phone.
  | { keyword: string; includeEmailAndPhone: boolean }
)

export type RelationExists = (predicate?: SQL, negate?: boolean) => ContactWhere

export type RawTable = Record<string, AnyColumn>
