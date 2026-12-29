import { z } from "zod"

/** Google writes its int64 ids as JSON numbers or strings; both are read as digit strings. */
const googleIdSchema = z
  .union([z.string(), z.number().int().nonnegative()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,20}$/))

const MAX_ANSWER_LENGTH = 5000
const MAX_COLUMNS = 200

const columnSchema = z.object({
  column_id: z.string().min(1).max(100),
  // The docs call the value `column_value` in the field table and `string_value` in the text.
  string_value: z.string().optional(),
  column_value: z.string().optional(),
  column_name: z.string().max(200).nullish(),
})

/**
 * What Google posts for one lead form submission (the lead form webhook,
 * https://developers.google.com/google-ads/webhook/docs/implementation). Fields the docs do not
 * list are ignored. `google_key` is the key the advertiser configured, sent in the body.
 */
export const googleLeadPayloadSchema = z.object({
  lead_id: z.string().min(1).max(200),
  google_key: z.string().min(1).max(500),
  form_id: googleIdSchema.optional(),
  campaign_id: googleIdSchema.optional(),
  adgroup_id: googleIdSchema.optional(),
  creative_id: googleIdSchema.optional(),
  asset_group_id: googleIdSchema.optional(),
  is_test: z.boolean().optional(),
  // The click of the ad (the key a conversion is sent by). An unreadable value is dropped, never a reason to lose the lead.
  gcl_id: z.string().optional().catch(undefined),
  lead_submit_time: z.string().max(64).optional(),
  user_column_data: z.array(columnSchema).max(MAX_COLUMNS).default([]),
})

export type GoogleLeadPayload = z.infer<typeof googleLeadPayloadSchema>

/** One answer as stored on the lead: the label the seller reads, the values, and Google's column id. */
export type GoogleLeadAnswer = {
  name: string
  values: string[]
  columnId: string
}

export const normaliseGoogleAnswers = (
  columns: GoogleLeadPayload["user_column_data"],
): GoogleLeadAnswer[] =>
  columns.map((column) => ({
    name: column.column_name?.trim() || column.column_id,
    values: [
      (column.string_value ?? column.column_value ?? "").slice(
        0,
        MAX_ANSWER_LENGTH,
      ),
    ],
    columnId: column.column_id,
  }))

/** Google click ids are 10 to 512 characters; anything else is not stored (the conversion tables refuse it). */
const MIN_CLICK_ID_LENGTH = 10
const MAX_CLICK_ID_LENGTH = 512

/** The click id of the lead (`gcl_id`), or null when absent or not a plausible id. */
export const googleLeadClickId = (
  payload: GoogleLeadPayload,
): string | null => {
  const clickId = payload.gcl_id?.trim()
  return clickId &&
    clickId.length >= MIN_CLICK_ID_LENGTH &&
    clickId.length <= MAX_CLICK_ID_LENGTH
    ? clickId
    : null
}

/** The ad of a Google lead: `adGroup~ad` when Google names both (video and discovery), else the campaign only. */
export const googleLeadAdKeys = (
  payload: GoogleLeadPayload,
): {
  adId: string | null
  adsetId: string | null
  campaignId: string | null
} => ({
  adId:
    payload.adgroup_id && payload.creative_id
      ? `${payload.adgroup_id}~${payload.creative_id}`
      : null,
  adsetId: payload.adgroup_id ?? null,
  campaignId: payload.campaign_id ?? null,
})

/** The lead's own submit time, or null when absent or unreadable (never invented). */
export const googleLeadSubmittedAt = (
  payload: GoogleLeadPayload,
): Date | null => {
  if (!payload.lead_submit_time) {
    return null
  }
  const parsed = new Date(payload.lead_submit_time)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

/** The first non-empty answer of a Google column id. */
export const findGoogleAnswer = (
  answers: readonly Pick<GoogleLeadAnswer, "columnId" | "values">[],
  columnId: string,
): string | undefined =>
  answers
    .find((answer) => answer.columnId === columnId)
    ?.values.find((value) => value.trim() !== "")
    ?.trim()

const ID_FIELDS = "form_id|campaign_id|adgroup_id|creative_id|asset_group_id"
const UNQUOTED_ID = new RegExp(
  `("(?:${ID_FIELDS})"\\s*:\\s*)(\\d+)(?=\\s*[,}])`,
  "g",
)

/**
 * Reads a delivery's text. Google's int64 ids may be JSON numbers above 2^53, which `JSON.parse`
 * rounds, so the digits of the id fields are quoted before parsing. `null` when the text is not
 * JSON or not a lead (nothing of the input is returned).
 */
export const parseGoogleLeadBody = (text: string): GoogleLeadPayload | null => {
  let json: unknown
  try {
    json = JSON.parse(text.replace(UNQUOTED_ID, '$1"$2"'))
  } catch {
    return null
  }
  const parsed = googleLeadPayloadSchema.safeParse(json)
  return parsed.success ? parsed.data : null
}
