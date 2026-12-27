import { z } from "zod"
import {
  ADS_PAGE_LIMIT,
  DEFAULT_API_VERSION,
  REPORTING_MAX_ROWS,
} from "../constants"
import { rescue } from "../exception"
import {
  type BoundedPages,
  fetchAllPages,
  fetchGraphPages,
} from "../lib/graph-pagination"
import type { GraphAttemptControl } from "../lib/http-client"
import { facebookAdsGraphClient } from "../lib/http-client"
import type { AdAccountDetails } from "../messaging-ads/types"
import type { FacebookAdAccount, FacebookCustomAudience } from "../schemas"

export function getAdAccounts(
  accessToken: string,
): Promise<FacebookAdAccount[]> {
  const endpoint = `${DEFAULT_API_VERSION}/me/adaccounts`

  return rescue(endpoint, () =>
    fetchAllPages<FacebookAdAccount>(endpoint, {
      fields: "id,name",
      limit: String(ADS_PAGE_LIMIT),
      access_token: accessToken,
    }),
  )
}

const adAccountDetailsResponseSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  currency: z.string(),
  timezone_name: z.string(),
  account_status: z.number(),
  // Phase 0 confirm: no Meta ad account field is documented as a universal
  // "minimum daily budget" guarantee — `min_daily_budget` is requested
  // best-effort and may be absent for some accounts/currencies.
  min_daily_budget: z.number().optional(),
  // Meta's Ad Account reference: `funding_source` is the "ID of the payment
  // method. If the account does not have a payment method it will still be
  // possible to create ads but these ads will get no delivery. Not available
  // if the account is disabled". It is a numeric string; an integer is
  // accepted too and kept as a string. Absent means "no payment method" only
  // when the user may advertise (see `user_tasks`): Meta hides it from a user
  // with ANALYZE alone (seen live 2026-12-25).
  funding_source: z
    .union([
      z.string().trim().min(1),
      z.number().int().refine(Number.isSafeInteger),
    ])
    .optional()
    .nullable(),
  // Meta's Ad Account reference lists `user_tasks` (list<string>): the tasks
  // the calling user has on this account. Values per "Ad Account, Assigned
  // Users": MANAGE, ADVERTISE, ANALYZE, DRAFT, AA_ANALYZE.
  user_tasks: z.array(z.string()).optional(),
})

/**
 * Extends the bare `getAdAccounts` listing with the fields the messaging-ads
 * wizard needs before it can render a budget input: currency (to label the
 * input), timezone (for schedule display), account status (advertisable
 * check), and a best-effort minimum daily budget.
 */
export function getAdAccountDetails(
  accessToken: string,
  adAccountId: string,
): Promise<AdAccountDetails> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}`

  return rescue(endpoint, async () => {
    const response = await facebookAdsGraphClient.get<unknown>(endpoint, {
      searchParams: {
        fields:
          "id,name,currency,timezone_name,account_status,min_daily_budget,funding_source,user_tasks",
        access_token: accessToken,
      },
    })
    const parsed = adAccountDetailsResponseSchema.parse(response)
    return {
      id: parsed.id,
      name: parsed.name,
      currency: parsed.currency,
      timezoneName: parsed.timezone_name,
      accountStatus: parsed.account_status,
      minDailyBudgetMinorUnits: parsed.min_daily_budget,
      hasPaymentMethod: parsed.funding_source != null,
      userTasks: parsed.user_tasks,
    }
  })
}

export function getCustomAudiences(
  accessToken: string,
  adAccountId: string,
): Promise<FacebookCustomAudience[]> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/customaudiences`

  return rescue(endpoint, () =>
    fetchAllPages<FacebookCustomAudience>(endpoint, {
      fields: "id,name,subtype",
      limit: String(ADS_PAGE_LIMIT),
      access_token: accessToken,
    }),
  )
}

/**
 * Ad accounts for the Marketing Messages create form. Separate from
 * `getAdAccounts` on purpose: that function's `FacebookAdAccount` shape is
 * consumed by the CTM wizard and must not grow fields.
 *
 * `tosAccepted` is returned as Graph's raw map. Deciding whether the
 * custom-audience terms are accepted is the caller's job
 * (`isCustomAudienceTosAccepted`), which keeps the key-name uncertainty in one
 * place instead of spread across the integration layer.
 */
export type MarketingMessagesAdAccount = {
  /** `act_<id>` — the value Graph endpoints take. */
  id: string
  /** Bare id — the value the ToS remediation link takes. */
  accountId: string
  name?: string
  currency: string
  /** IANA name; insights day boundaries are midnight in it. */
  timezoneName: string | null
  tosAccepted: Record<string, number>
}

type MarketingMessagesAdAccountResponse = {
  id: string
  account_id: string
  name?: string
  currency: string
  timezone_name?: string
  tos_accepted?: Record<string, number>
}

export function getMarketingMessagesAdAccounts(
  accessToken: string,
): Promise<MarketingMessagesAdAccount[]> {
  const endpoint = `${DEFAULT_API_VERSION}/me/adaccounts`

  return rescue(endpoint, async () => {
    const rows = await fetchAllPages<MarketingMessagesAdAccountResponse>(
      endpoint,
      {
        fields: "name,account_id,currency,timezone_name,tos_accepted",
        limit: String(ADS_PAGE_LIMIT),
        access_token: accessToken,
      },
    )
    return rows.map((row) => ({
      id: row.id,
      accountId: row.account_id,
      name: row.name,
      currency: row.currency,
      timezoneName: row.timezone_name ?? null,
      tosAccepted: row.tos_accepted ?? {},
    }))
  })
}

const reportingAdAccountSchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  currency: z.string(),
  timezone_name: z.string(),
  account_status: z.number(),
})
export type ReportingAdAccount = z.infer<typeof reportingAdAccountSchema>

type ReportingAdAccountsOptions = {
  maxRows?: number
  /** Asked before every page request; true aborts the read with `GraphReadStoppedError`. */
  shouldStop?: () => Promise<boolean>
  attempts?: GraphAttemptControl
}

/** One paginated `me/adaccounts` call carrying everything the reporting UI needs (no per-account detail reads). */
export function listReportingAdAccounts(
  accessToken: string,
  {
    maxRows = REPORTING_MAX_ROWS,
    shouldStop,
    attempts,
  }: ReportingAdAccountsOptions = {},
): Promise<BoundedPages<ReportingAdAccount>> {
  const endpoint = `${DEFAULT_API_VERSION}/me/adaccounts`

  return rescue(endpoint, async () => {
    const { data, truncated } = await fetchGraphPages<unknown>(
      endpoint,
      {
        fields: "id,name,currency,timezone_name,account_status",
        limit: String(ADS_PAGE_LIMIT),
        access_token: accessToken,
      },
      { maxRows, shouldStop, ...(attempts ? { attempts } : {}) },
    )
    return { data: z.array(reportingAdAccountSchema).parse(data), truncated }
  })
}
