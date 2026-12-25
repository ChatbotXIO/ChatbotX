import type { MessagingAdTargeting } from "./types"

/** One creator post a brand can promote, as returned by Meta's Content Discovery API. */
export type PartnershipContent = {
  contentId: string
  permalink?: string
  caption?: string
  mediaType?: string
  /** `YYYY-MM-DD`. */
  createdAt?: string
  author?: { displayName?: string; igUserId?: string }
  adUsage?: string
  /** Meta's `ad_eligibility` is `AD_READY`, read from the `partnership_info` entry whose `tagged_partner` is the brand; false when there is none. */
  isAdReady: boolean
  permissionStatus?: string
  eligibilityErrors: { code?: string; message?: string; severity?: string }[]
}

export type PartnershipContentPage = {
  items: PartnershipContent[]
  /** Cursor for the next page, `null` on the last page. */
  nextCursor: string | null
}

export type ListPartnershipContentInput = {
  accessToken: string
  businessId: string
  igUserId: string
  pageId: string
  limit: number
  after?: string
  /**
   * Direct lookup (Meta: `content_ids`, `permalinks`, `ad_codes`, max 50
   * each). Only one kind per request, and none with the search filters or
   * paging; the first one set here is the one sent.
   */
  contentIds?: string[]
  permalinks?: string[]
  adCodes?: string[]
}

export type CreatePartnershipAdSetInput = {
  accessToken: string
  adAccountId: string
  campaignId: string
  name: string
  dailyBudgetMinorUnits: number
  targeting: MessagingAdTargeting
  startTime?: string
  endTime?: string
}

export type CreatePartnershipAdCreativeInput = {
  accessToken: string
  adAccountId: string
  name: string
  /** The brand's Facebook Page id (`object_id` and sponsor page). */
  pageId: string
  /** The brand's Instagram professional account id (sponsor). */
  instagramId: string
  /** Meta's `content_id` of the creator's Instagram media (`source_instagram_media_id`). */
  contentId: string
}
