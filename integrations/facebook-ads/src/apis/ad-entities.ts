import { z } from "zod"
import {
  ADS_PAGE_LIMIT,
  DEFAULT_API_VERSION,
  REPORTING_MAX_ROWS,
} from "../constants"
import { rescue } from "../exception"
import { type BoundedPages, fetchGraphPages } from "../lib/graph-pagination"

// ---------------------------------------------------------------------------
// Reporting inventory of campaigns and ad sets (`out/plan/ads-api-map.md` §1):
// configured status, delivery status, issues, budget and (ad set) schedule.
// One cursor-paged read per account edge, never one call per row. Without an
// `effective_status` filter Meta returns only what is not archived or deleted
// (Ad Account campaigns reference); an archived or deleted entity with
// delivery still comes back in the level insights.
// ---------------------------------------------------------------------------

/** At most this many issues or review notes are kept per entity, each cut to `MAX_NOTE_LENGTH`: they live in report snapshots. */
const MAX_NOTES = 3
const MAX_NOTE_LENGTH = 300

const note = (value: string | undefined): string | null =>
  value ? value.slice(0, MAX_NOTE_LENGTH) : null

/** `issues_info` entries; an unexpected shape is no issue rather than a failed read. */
export const issuesInfoSchema = z
  .array(
    z.object({
      error_code: z.union([z.number(), z.string()]).optional(),
      error_summary: z.string().optional(),
      error_message: z.string().optional(),
    }),
  )
  .optional()
  .catch(undefined)
  .transform((issues) =>
    (issues ?? []).slice(0, MAX_NOTES).map((issue) => ({
      code: issue.error_code === undefined ? null : String(issue.error_code),
      summary: note(issue.error_summary),
      message: note(issue.error_message),
    })),
  )
export type MetaEntityIssue = z.output<typeof issuesInfoSchema>[number]

/**
 * An ad's `ad_review_feedback`, read as its `global` map of policy to message
 * (the exact payload is unconfirmed on a live account); any other shape is no
 * feedback rather than a failed read.
 */
export const adReviewFeedbackSchema = z
  .object({ global: z.record(z.string(), z.string()).optional() })
  .optional()
  .catch(undefined)
  .transform((feedback) =>
    Object.entries(feedback?.global ?? {})
      .slice(0, MAX_NOTES)
      .map(([policy, message]) => ({
        policy: policy.slice(0, MAX_NOTE_LENGTH),
        message: note(message),
      })),
  )
export type MetaAdReviewFeedback = z.output<typeof adReviewFeedbackSchema>

const minorUnitsField = z
  .union([z.string(), z.number()])
  .optional()
  .transform((value) => {
    const parsed = Number(value)
    return value === undefined || value === "" || !Number.isFinite(parsed)
      ? null
      : parsed
  })

const budgetShape = {
  daily_budget: minorUnitsField,
  lifetime_budget: minorUnitsField,
  budget_remaining: minorUnitsField,
}

/** A budget in the account currency's minor units; Meta sets one on the campaign or on the ad set, never both. */
export type MetaBudget = {
  period: "daily" | "lifetime"
  amountMinor: number
  remainingMinor: number | null
}

const budgetOf = (raw: {
  daily_budget: number | null
  lifetime_budget: number | null
  budget_remaining: number | null
}): MetaBudget | null => {
  const remainingMinor = raw.budget_remaining
  if (raw.daily_budget !== null && raw.daily_budget > 0) {
    return { period: "daily", amountMinor: raw.daily_budget, remainingMinor }
  }
  if (raw.lifetime_budget !== null && raw.lifetime_budget > 0) {
    return {
      period: "lifetime",
      amountMinor: raw.lifetime_budget,
      remainingMinor,
    }
  }
  return null
}

const entityShape = {
  id: z.string().trim().min(1),
  name: z.string().optional(),
  status: z.string().optional(),
  effective_status: z.string().optional(),
  issues_info: issuesInfoSchema,
  ...budgetShape,
}

const toEntity = <Raw extends z.output<z.ZodObject<typeof entityShape>>>({
  id,
  name,
  status,
  effective_status,
  issues_info,
  daily_budget,
  lifetime_budget,
  budget_remaining,
}: Raw) => ({
  id,
  name: name ?? null,
  configuredStatus: status ?? null,
  effectiveStatus: effective_status ?? null,
  issues: issues_info,
  budget: budgetOf({ daily_budget, lifetime_budget, budget_remaining }),
})

const CAMPAIGN_FIELDS =
  "id,name,status,effective_status,issues_info,daily_budget,lifetime_budget,budget_remaining"

const campaignSchema = z.object(entityShape).transform(toEntity)
export type MetaCampaignEntity = z.output<typeof campaignSchema>

const AD_SET_FIELDS =
  "id,name,campaign_id,status,effective_status,issues_info,daily_budget,lifetime_budget,budget_remaining,start_time,end_time"

const adSetSchema = z
  .object({
    ...entityShape,
    campaign_id: z.string().optional(),
    start_time: z.string().optional(),
    end_time: z.string().optional(),
  })
  .transform(({ campaign_id, start_time, end_time, ...raw }) => ({
    ...toEntity(raw),
    campaignId: campaign_id ?? null,
    startTime: start_time ?? null,
    endTime: end_time ?? null,
  }))
export type MetaAdSetEntity = z.output<typeof adSetSchema>

type EntityListInput = {
  accessToken: string
  adAccountId: string
  maxRows?: number
  shouldStop?: () => Promise<boolean>
}

function listEntities<Entity>(
  edge: "campaigns" | "adsets",
  fields: string,
  schema: z.ZodType<Entity, unknown>,
  {
    accessToken,
    adAccountId,
    maxRows = REPORTING_MAX_ROWS,
    shouldStop,
  }: EntityListInput,
): Promise<BoundedPages<Entity>> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/${edge}`

  return rescue(endpoint, async () => {
    const { data, truncated } = await fetchGraphPages<unknown>(
      endpoint,
      { fields, limit: String(ADS_PAGE_LIMIT), access_token: accessToken },
      { maxRows, shouldStop },
    )
    return { data: z.array(schema).parse(data), truncated }
  })
}

/** Every campaign of the account that is not archived or deleted, in one cursor-paged read. */
export const listAccountCampaigns = (
  input: EntityListInput,
): Promise<BoundedPages<MetaCampaignEntity>> =>
  listEntities("campaigns", CAMPAIGN_FIELDS, campaignSchema, input)

/** Every ad set of the account that is not archived or deleted, in one cursor-paged read. */
export const listAccountAdSets = (
  input: EntityListInput,
): Promise<BoundedPages<MetaAdSetEntity>> =>
  listEntities("adsets", AD_SET_FIELDS, adSetSchema, input)

/**
 * Meta's ad-account currency offsets
 * (developers.facebook.com/documentation/ads-commerce/marketing-api/currencies):
 * 100 by default, 1 for these. Meta's list, not ISO 4217 (`TWD` has two ISO
 * decimals but offset 1).
 */
const OFFSET_ONE_CURRENCIES: ReadonlySet<string> = new Set([
  "CLP",
  "COP",
  "CRC",
  "HUF",
  "IDR",
  "ISK",
  "JPY",
  "KRW",
  "PYG",
  "TWD",
  "VND",
])

/** A Meta budget amount (minor units of the account currency) in major units. */
export const metaMinorToMajor = (minor: number, currency: string): number =>
  OFFSET_ONE_CURRENCIES.has(currency.toUpperCase()) ? minor : minor / 100
