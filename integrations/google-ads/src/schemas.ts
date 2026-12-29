import type {
  Context,
  Handler,
  Oauth2AuthValue,
  Oauth2Config,
} from "@chatbotx.io/sdk"
import { z } from "zod"
import type { GoogleAdsUploadMethod } from "./lib/scopes"

/**
 * The platform `googleAds` credential (its own OAuth app: client id + secret +
 * developer token) plus the redirect URI of this connect.
 */
export type GoogleAdsConfig = Oauth2Config & {
  /** Optional: Google ignores the developer token since the 2026-09 sunset. */
  developerToken?: string
  /** Absent = Data Manager. */
  uploadMethod?: GoogleAdsUploadMethod
}

export type GoogleAdsMetadata = {
  scope?: string
  /** Google account id (`sub`). */
  accountId?: string
  email?: string
  /** Transport this connection's new conversions use; absent = Data Manager. Not secret. */
  uploadMethod?: GoogleAdsUploadMethod
  /** Only ever present inside the encrypted connect session; never persisted. */
  developerToken?: string
  customerId?: string
  loginCustomerId?: string | null
  descriptiveName?: string
  currencyCode?: string
}

export type GoogleAdsAuthValue = Oauth2AuthValue & {
  metadata: GoogleAdsMetadata
}

// ── Google Ads API responses (only the fields we read) ────────────────────────

export const accessibleCustomersSchema = z.object({
  resourceNames: z.array(z.string()).default([]),
})

const customerSchema = z.object({
  // Only the attributes a query selects come back (a campaign report selects no id).
  id: z.string().optional(),
  descriptiveName: z.string().optional(),
  manager: z.boolean().optional(),
  status: z.string().optional(),
  currencyCode: z.string().optional(),
  timeZone: z.string().optional(),
  conversionTrackingSetting: z
    .object({
      googleAdsConversionCustomer: z.string().optional(),
      acceptedCustomerDataTerms: z.boolean().optional(),
      conversionTrackingStatus: z.string().optional(),
    })
    .optional(),
})

const customerClientSchema = z.object({
  id: z.string(),
  descriptiveName: z.string().optional(),
  manager: z.boolean().optional(),
  status: z.string().optional(),
  currencyCode: z.string().optional(),
})

export const conversionActionSchema = z.object({
  id: z.string(),
  resourceName: z.string(),
  name: z.string(),
  category: z.string().optional(),
  status: z.string().optional(),
  countingType: z.string().optional(),
  clickThroughLookbackWindowDays: z.union([z.string(), z.number()]).optional(),
  // Absent when the enum holds its default (proto3 JSON); a wrongly typed
  // value must not fail the whole listing.
  attributionModelSettings: z
    .object({ attributionModel: z.string().optional().catch(undefined) })
    .optional()
    .catch(undefined),
})

/** One campaign's delivery over a range, in the customer's currency (cost in micros, as Google sends it). */
export type GoogleAdsCampaignRow = {
  id: string
  name: string
  /** Google's `CampaignStatus` (ENABLED, PAUSED, REMOVED, ...). */
  status: string
  costMicros: number
  impressions: number
  clicks: number
}

/** `currencyCode` and `timeZone` are null when Google returned no row (a range without campaigns). */
export type GoogleAdsCampaignReport = {
  currencyCode: string | null
  timeZone: string | null
  campaigns: GoogleAdsCampaignRow[]
}

/** Google's own level names: an "ad set" is an ad group there. */
export type GoogleAdsReportLevel = "campaign" | "adGroup" | "ad"

/** A campaign budget as Google sets it (campaign only, maybe shared by several campaigns); amounts in micros. */
export type GoogleAdsCampaignBudget = {
  id: string | null
  /** `BudgetPeriod`: DAILY uses `amountMicros`, CUSTOM_PERIOD `totalAmountMicros`. */
  period: string
  amountMicros: number | null
  totalAmountMicros: number | null
  explicitlyShared: boolean
  /** Campaigns actively using the budget. */
  referenceCount: number
}

/** Where a campaign, ad group or ad sits, as one report row names it. */
export type GoogleAdsEntityRef = {
  level: GoogleAdsReportLevel
  /** Campaign or ad group id; an ad is `adGroupId~adId` (Google's ad id is unique only inside its ad group). */
  id: string
  name: string | null
  /** Ads only: Google's own ad id. */
  adId: string | null
  /** Ads only: `AdType` (the name exists only for some types). */
  adType: string | null
  campaignId: string
  campaignName: string | null
  /** Campaigns only: `AdvertisingChannelType` (PERFORMANCE_MAX has no ad group and no ad). */
  channelType: string | null
  adGroupId: string | null
  adGroupName: string | null
}

/** A listed campaign, ad group or ad: its own status and, for a campaign, its budget. */
export type GoogleAdsEntity = GoogleAdsEntityRef & {
  /** `CampaignStatus` / `AdGroupStatus` / `AdGroupAdStatus`. */
  status: string
  budget: GoogleAdsCampaignBudget | null
}

/**
 * A listed entity for the inventory sync: the entity's own status plus
 * `primary_status` and its reasons (campaign and ad group) or the ad's policy
 * approval. Docs only, not checked on a real account.
 */
export type GoogleAdsInventoryEntity = GoogleAdsEntity & {
  primaryStatus: string | null
  primaryStatusReasons: string[]
  /** Campaigns: `start_date_time` / `end_date_time` as Google sends them ("yyyy-MM-dd HH:mm:ss" in the customer's time zone); null when absent (no end = runs indefinitely). */
  startDateTime: string | null
  endDateTime: string | null
  /** `PolicyApprovalStatus` of an ad (`APPROVED`, `APPROVED_LIMITED`, `AREA_OF_INTEREST_ONLY`, `DISAPPROVED`). */
  approvalStatus: string | null
  /** `PolicyReviewStatus` of an ad (`REVIEW_IN_PROGRESS`, `REVIEWED`, `UNDER_APPEAL`, `ELIGIBLE_MAY_SERVE`). */
  reviewStatus: string | null
}

/** One `change_status` row: which resource changed and how (`ADDED`, `CHANGED`, `REMOVED`). Names only, never data. */
export type GoogleAdsChangeStatusRow = {
  /** `CAMPAIGN`, `AD_GROUP`, `AD_GROUP_AD` or `CAMPAIGN_BUDGET` (the types the query asks for). */
  resourceType: string
  resourceStatus: string
  /** Resource names of the changed resource and of the parents Google filled in. */
  campaign: string | null
  adGroup: string | null
  adGroupAd: string | null
  campaignBudget: string | null
}

/** One `change_event` row (https://developers.google.com/google-ads/api/docs/change-event, read 2026-12-27). */
export type GoogleAdsChangeEventRow = {
  /** `customers/{id}/changeEvents/{timestamp_micros}~{command_index}~{mutate_index}`: unique, the event's identity. */
  resourceName: string
  /** Account-local `yyyy-MM-dd HH:mm:ss.SSSSSS`. */
  changeDateTime: string
  changeResourceType: string
  /** The changed resource, e.g. `customers/1/campaigns/2`. */
  changeResourceName: string | null
  resourceChangeOperation: string | null
  clientType: string | null
  userEmail: string | null
  /** Comma-separated field paths. */
  changedFields: string[]
  campaign: string | null
  adGroup: string | null
}

/**
 * Which entities a targeted inventory read returns: the ones named by resource
 * name, the ones under campaigns or ad groups (by id), or the campaigns that use
 * the named budgets.
 */
export type GoogleAdsInventoryFilter = {
  by: "resourceName" | "campaignId" | "adGroupId" | "campaignBudget"
  values: string[]
}

/** The customer's own facts for the account row. */
export type GoogleAdsCustomerSummary = {
  id: string
  name: string | null
  currencyCode: string | null
  timeZone: string | null
  /** `CustomerStatus`: `ENABLED`, `CANCELED`, `SUSPENDED`, `CLOSED`. */
  status: string | null
}

/** One entity's numbers over a range; cost in micros. A metric Google does not have at the level is null. */
export type GoogleAdsLevelMetrics = GoogleAdsEntityRef & {
  costMicros: number
  impressions: number
  clicks: number
  conversions: number
  conversionsValue: number
  allConversions: number
  /** Campaign and ad group only. */
  messageChats: number | null
  /** Campaign only, ranges of at most 92 days. */
  uniqueUsers: number | null
}

/** One entity's conversions of the PURCHASE category over a range. */
export type GoogleAdsLevelPurchases = {
  id: string
  conversions: number
  conversionsValue: number
}

/** A level's numbers; `currencyCode`/`timeZone` are the customer's, null when Google returned no row. */
export type GoogleAdsLevelMetricsRead = {
  currencyCode: string | null
  timeZone: string | null
  rows: GoogleAdsLevelMetrics[]
}

/** Which numbers an insights read returns: a day per ad, or an hour per ad group (Google has no `segments.hour` on ads). */
export type GoogleAdsInsightGrain = "daily" | "hourly"

/** One entity in one account-local day (or hour); cost in micros, conversions fractional. */
export type GoogleAdsInsightRow = {
  /** Ad group id (hourly) or `adGroupId~adId` (daily), as the inventory keys them. */
  entityKey: string
  /** `YYYY-MM-DD` in the account's time zone. */
  date: string
  /** 0-23 for hourly, null for daily. */
  hour: number | null
  costMicros: number
  impressions: number
  clicks: number
  conversions: number
  conversionsValue: number
  allConversions: number
}

/** One day of one conversion action as Google reports it (by conversion date, the basis ChatbotX counts by). */
export type GoogleAdsConversionReportRow = {
  date: string
  conversionActionId: string
  name: string
  conversions: number
  value: number
}

const int64Schema = z.union([z.string(), z.number()])

export const searchStreamResponseSchema = z.array(
  z.object({
    results: z
      .array(
        z.object({
          customer: customerSchema.optional(),
          customerClient: customerClientSchema.optional(),
          conversionAction: conversionActionSchema.optional(),
          campaign: z
            .object({
              id: z.string(),
              name: z.string().optional(),
              status: z.string().optional(),
              advertisingChannelType: z.string().optional(),
              // Inventory sync only (docs only, not checked on a real account).
              primaryStatus: z.string().optional(),
              primaryStatusReasons: z.array(z.string()).optional(),
              // Customer time zone, "yyyy-MM-dd HH:mm:ss" (Campaign reference, v25).
              startDateTime: z.string().optional(),
              endDateTime: z.string().optional(),
            })
            .optional(),
          // `change_status`: names (not data) of what changed; the parent fields are resource names.
          changeStatus: z
            .object({
              resourceType: z.string().optional(),
              resourceStatus: z.string().optional(),
              lastChangeDateTime: z.string().optional(),
              campaign: z.string().optional(),
              adGroup: z.string().optional(),
              adGroupAd: z.string().optional(),
              campaignBudget: z.string().optional(),
            })
            .optional(),
          // `change_event`: who changed what and when. Only these fields are read; the old and new resources are never selected.
          changeEvent: z
            .object({
              resourceName: z.string().optional(),
              changeDateTime: z.string().optional(),
              changeResourceType: z.string().optional(),
              changeResourceName: z.string().optional(),
              resourceChangeOperation: z.string().optional(),
              clientType: z.string().optional(),
              userEmail: z.string().optional(),
              // A FieldMask is a comma-separated list of paths in the JSON form.
              changedFields: z.string().optional(),
              campaign: z.string().optional(),
              adGroup: z.string().optional(),
            })
            .optional(),
          campaignBudget: z
            .object({
              id: z.string().optional(),
              period: z.string().optional(),
              amountMicros: int64Schema.optional(),
              totalAmountMicros: int64Schema.optional(),
              // Proto3 JSON leaves a `false` out.
              explicitlyShared: z.boolean().optional(),
              referenceCount: int64Schema.optional(),
            })
            .optional(),
          adGroup: z
            .object({
              id: z.string(),
              name: z.string().optional(),
              status: z.string().optional(),
              primaryStatus: z.string().optional(),
              primaryStatusReasons: z.array(z.string()).optional(),
            })
            .optional(),
          adGroupAd: z
            .object({
              status: z.string().optional(),
              primaryStatus: z.string().optional(),
              primaryStatusReasons: z.array(z.string()).optional(),
              policySummary: z
                .object({
                  approvalStatus: z.string().optional(),
                  reviewStatus: z.string().optional(),
                })
                .optional(),
              ad: z.object({
                id: z.string(),
                name: z.string().optional(),
                type: z.string().optional(),
              }),
            })
            .optional(),
          recommendation: z
            .object({
              resourceName: z.string().optional(),
              type: z.string().optional(),
              // Proto3 JSON leaves a `false` out.
              dismissed: z.boolean().optional(),
              campaign: z.string().optional(),
              campaigns: z.array(z.string()).optional(),
              adGroup: z.string().optional(),
            })
            .optional(),
          segments: z
            .object({
              recommendationType: z.string().optional(),
              date: z.string().optional(),
              // 0-23, set when the query selects `segments.hour` (proto3 JSON leaves hour 0 out).
              hour: z.number().optional(),
              conversionAction: z.string().optional(),
              conversionActionName: z.string().optional(),
              conversionActionCategory: z.string().optional(),
            })
            .optional(),
          // Doubles arrive as JSON numbers; absent when zero is not guaranteed, so default at the reader.
          metrics: z
            .object({
              conversionsByConversionDate: z.number().optional(),
              conversionsValueByConversionDate: z.number().optional(),
              conversions: z.number().optional(),
              conversionsValue: z.number().optional(),
              allConversions: z.number().optional(),
              messageChats: int64Schema.optional(),
              uniqueUsers: int64Schema.optional(),
              // int64 fields are JSON strings in proto3 JSON.
              costMicros: int64Schema.optional(),
              impressions: int64Schema.optional(),
              clicks: int64Schema.optional(),
              optimizationScoreUrl: z.string().optional(),
            })
            .optional(),
        }),
      )
      .default([]),
  }),
)

export const ingestResponseSchema = z.object({
  requestId: z.string().optional(),
  fieldWarnings: z.array(z.unknown()).optional(),
})

// Proto3 JSON omits enum fields holding their default value, so every enum is
// optional-with-default rather than required.
const reasonCountSchema = z.object({
  reason: z.string().default("PROCESSING_ERROR_REASON_UNSPECIFIED"),
  recordCount: z.union([z.string(), z.number()]).optional(),
})

const ingestionStatusSchema = z.object({
  recordCount: z.union([z.string(), z.number()]).optional(),
})

export const requestStatusResponseSchema = z.object({
  requestStatusPerDestination: z
    .array(
      z.object({
        // The shape of `destination` is deliberately not relied on: a
        // one-destination request has exactly one entry.
        destination: z.unknown().optional(),
        requestStatus: z.string().default("REQUEST_STATUS_UNKNOWN"),
        errorInfo: z
          .object({ errorCounts: z.array(reasonCountSchema).default([]) })
          .optional(),
        warningInfo: z
          .object({ warningCounts: z.array(reasonCountSchema).default([]) })
          .optional(),
        // Documented name (Data Manager REST `RequestStatusPerDestination`).
        eventsIngestionStatus: ingestionStatusSchema.optional(),
        // Earlier spelling this adapter shipped with; still tolerated.
        ingestEventsStatus: ingestionStatusSchema.optional(),
      }),
    )
    .default([]),
})

// ── Results returned by our API wrappers ──────────────────────────────────────

export type GoogleAdsCustomer = {
  id: string
  descriptiveName: string | null
  manager: boolean
  status: string | null
  currencyCode: string | null
  /** Customer that owns conversion actions; `null` when tracking is not set up. */
  conversionCustomerId: string | null
  acceptedCustomerDataTerms: boolean | null
  conversionTrackingStatus: string | null
}

export type GoogleAdsClientCustomer = {
  id: string
  descriptiveName: string | null
  currencyCode: string | null
}

export type GoogleAdsConversionAction = {
  id: string
  resourceName: string
  name: string
  category: string
  status: string
  countingType: string
  clickThroughLookbackWindowDays: number | null
  /**
   * `AttributionModel` enum name; `EXTERNAL` means conversions come from a
   * third-party attribution source, which Data Manager cannot ingest.
   */
  attributionModel: string | null
}

export type GoogleAdsClickIdType = "gclid" | "gbraid"

/** One consent answer; an absent key is omitted from the upload. */
export type GoogleAdsIngestConsentStatus = "granted" | "denied"

export type GoogleAdsIngestConsent = {
  adUserData?: GoogleAdsIngestConsentStatus
  adPersonalization?: GoogleAdsIngestConsentStatus
}

/**
 * Customer-matching identifiers for Data Manager `userData`: lowercase-or-
 * uppercase hex SHA-256 digests (64 chars), already normalised and hashed by
 * the caller. Validated again at the wire, never trusted by type alone.
 */
export type GoogleAdsIngestUserIdentifiers = {
  emailAddress?: string
  phoneNumber?: string
}

/** Data Manager `userProperties`: advertiser-assessed customer facts, validated again at the wire. */
export type GoogleAdsIngestUserProperties = {
  customerType?: string
  customerValueBucket?: string
}

export type GoogleAdsIngestEvent = {
  transactionId: string
  eventTimestamp: Date
  clickIdType: GoogleAdsClickIdType
  clickId: string
  value?: number
  currency?: string
  /** From the event's immutable options snapshot, already filtered for the transport. */
  consent?: GoogleAdsIngestConsent
  /** Data Manager only; the legacy transport ignores it. */
  userIdentifiers?: GoogleAdsIngestUserIdentifiers
  /** Data Manager only; the legacy transport ignores it. */
  userProperties?: GoogleAdsIngestUserProperties
}

/** What a legacy upload came back with that is not an error to throw. */
export type GoogleAdsLegacyUploadOutcome =
  /** Google recorded the conversion synchronously; `requestId` is `legacy:<jobId>`. */
  | { kind: "completed"; requestId: string; fieldWarnings: unknown[] }
  /** `validateOnly` was accepted; nothing was recorded. */
  | { kind: "validated"; fieldWarnings: unknown[] }
  /** Google-side transient failure: send the same conversion again later. */
  | { kind: "retry"; reason: "tooRecent" | "transient" }
  /** Google already holds this click/order id: on a replay this means "recorded". */
  | { kind: "duplicate" }

/** Result of the `ingestEvent` action, whichever transport the event is pinned to. */
export type GoogleAdsIngestOutcome =
  /** Data Manager accepted the request; its outcome is polled via `requestId`. */
  | {
      kind: "accepted"
      requestId: string | null
      fieldWarnings: unknown[]
    }
  | GoogleAdsLegacyUploadOutcome

export type GoogleAdsRequestStatus = {
  requestStatus: string
  recordCount: number | null
  errorCounts: { reason: string; recordCount: number }[]
  warningCounts: { reason: string; recordCount: number }[]
}

/** The own status a status write sets (`CampaignStatus`, `AdGroupStatus`, `AdGroupAdStatus`). */
export type GoogleAdsEntityStatus = "ENABLED" | "PAUSED"

/** One operation's error: the `errorCode` family and value (e.g. `databaseError` / `CONCURRENT_MODIFICATION`). */
export type GoogleAdsOperationError = {
  category: string | null
  reason: string | null
  message: string | null
}

/** One operation's answer: done (Google named the resource), refused with its error, or not said. */
export type GoogleAdsStatusMutateResult =
  | { id: string; kind: "done" }
  | { id: string; kind: "failed"; error: GoogleAdsOperationError }
  | { id: string; kind: "unknown" }

/** One recommendation Google lists for the customer, not dismissed; its targets as our ids. */
export type GoogleAdsRecommendation = {
  resourceName: string
  type: string | null
  /** Campaign ids it targets (`recommendation.campaign`, `recommendation.campaigns`). */
  campaignIds: string[]
  /** The ad group id it targets (`recommendation.ad_group`), set only for a single ad group. */
  adGroupId: string | null
}

/**
 * What the recommendations are read for. GAQL combines `WHERE` conditions
 * with AND only, so one query cannot be narrowed to "this campaign OR a
 * campaign in this list": an ad group scope narrows on `recommendation.ad_group`
 * (filterable, v25 field reference); a campaign scope reads the account's
 * recommendations (campaign ones name `campaign` or the repeated `campaigns`).
 */
export type GoogleAdsRecommendationScope =
  | { level: "campaign" }
  | { level: "adGroup"; ids: readonly string[] }

/** The recommendations read; `complete: false` when the row bound was hit and some may be missing. */
export type GoogleAdsRecommendations = {
  items: GoogleAdsRecommendation[]
  complete: boolean
}

/** The Google Ads UI links by `campaignId:type`; `complete: false` when the row bound was hit. */
export type GoogleAdsOptimizationScoreUrls = {
  urls: Record<string, string>
  complete: boolean
}

/** Sent as the `developer-token` header only when present. */
type DeveloperToken = { developerToken?: string }

export type GoogleAdsActions = {
  resolveConversionCustomer: Handler<
    { ctx: Context<GoogleAdsAuthValue>; props: DeveloperToken },
    GoogleAdsCustomer
  >
  getConversionReport: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & {
        conversionCustomerId: string
        /** First and last day (YYYY-MM-DD, the account's timezone), inclusive. */
        from: string
        to: string
      }
    },
    GoogleAdsConversionReportRow[]
  >
  getCampaignReport: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & {
        customerId: string
        /** First and last day (YYYY-MM-DD, the account's timezone), inclusive. */
        from: string
        to: string
      }
    },
    GoogleAdsCampaignReport
  >
  getLevelEntities: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & {
        customerId: string
        level: GoogleAdsReportLevel
      }
    },
    GoogleAdsEntity[]
  >
  /** `getLevelEntities` with the status fields the inventory sync stores (one SearchStream). */
  getInventoryEntities: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & {
        customerId: string
        level: GoogleAdsReportLevel
      }
    },
    GoogleAdsInventoryEntity[]
  >
  /**
   * `getInventoryEntities` limited by `filter` (one SearchStream per call).
   */
  getInventoryEntitiesWhere: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & {
        customerId: string
        level: GoogleAdsReportLevel
        filter: GoogleAdsInventoryFilter
      }
    },
    GoogleAdsInventoryEntity[]
  >
  /**
   * `change_status` rows whose last change is in `[from, to)` (account-local
   * `yyyy-MM-dd HH:mm:ss`), oldest first, at most `GOOGLE_ADS_CHANGE_STATUS_LIMIT`
   * (one SearchStream).
   */
  getChangeStatus: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & { customerId: string; from: string; to: string }
    },
    GoogleAdsChangeStatusRow[]
  >
  /**
   * `change_event` rows in `[from, to)` (account-local `yyyy-MM-dd HH:mm:ss`),
   * newest first, at most `limit` (one SearchStream). Google keeps 30 days, needs
   * a date filter and a LIMIT of at most 10,000, and shows a change up to 3
   * minutes late. Optionally narrowed to one campaign or ad group resource name.
   */
  getChangeEvents: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & {
        customerId: string
        from: string
        to: string
        limit: number
        campaignResourceName?: string
        adGroupResourceName?: string
      }
    },
    GoogleAdsChangeEventRow[]
  >
  /** The customer's name, currency, timezone and status (one SearchStream). */
  getCustomerSummary: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & { customerId: string }
    },
    GoogleAdsCustomerSummary | null
  >
  getLevelMetrics: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & {
        customerId: string
        level: GoogleAdsReportLevel
        from: string
        to: string
        /** Campaign only: adds `metrics.unique_users` (Google refuses ranges over 92 days). */
        withReach: boolean
      }
    },
    GoogleAdsLevelMetricsRead
  >
  /**
   * Daily numbers per ad, or hourly numbers per ad group, over a range (one
   * SearchStream). Up to `GOOGLE_ADS_LEVEL_ROW_LIMIT + 1` rows: one more than
   * the limit means the read was cut.
   */
  getInsightRows: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & {
        customerId: string
        grain: GoogleAdsInsightGrain
        from: string
        to: string
      }
    },
    GoogleAdsInsightRow[]
  >
  getLevelPurchases: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & {
        customerId: string
        level: GoogleAdsReportLevel
        from: string
        to: string
      }
    },
    GoogleAdsLevelPurchases[]
  >
  /** The objects' own status now, by id (one SearchStream); absent ids are not the customer's. */
  getEntityStatuses: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & {
        customerId: string
        level: GoogleAdsReportLevel
        ids: string[]
      }
    },
    Record<string, string>
  >
  /** Sets the objects' own status in one partial-failure mutate (one quota operation per id). */
  updateEntityStatus: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & {
        customerId: string
        level: GoogleAdsReportLevel
        ids: string[]
        status: GoogleAdsEntityStatus
      }
    },
    GoogleAdsStatusMutateResult[]
  >
  getRecommendations: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & {
        customerId: string
        scope: GoogleAdsRecommendationScope
      }
    },
    GoogleAdsRecommendations
  >
  getOptimizationScoreUrls: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & { customerId: string; campaignIds: string[] }
    },
    GoogleAdsOptimizationScoreUrls
  >
  listConversionActions: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: DeveloperToken & { conversionCustomerId: string }
    },
    GoogleAdsConversionAction[]
  >
  ingestEvent: Handler<
    {
      ctx: Context<GoogleAdsAuthValue>
      props: {
        loginAccountId: string
        operatingAccountId: string
        conversionActionId: string
        event: GoogleAdsIngestEvent
        validateOnly?: boolean
        /** Transport the event is pinned to; absent = Data Manager. */
        uploadMethod?: GoogleAdsUploadMethod
        /** Only the legacy transport sends it, and only when present. */
        developerToken?: string
      }
    },
    GoogleAdsIngestOutcome
  >
  retrieveRequestStatus: Handler<
    { ctx: Context<GoogleAdsAuthValue>; props: { requestId: string } },
    GoogleAdsRequestStatus[]
  >
}
