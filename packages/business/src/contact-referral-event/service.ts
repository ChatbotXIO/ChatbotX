import {
  type DatabaseClient,
  db,
  isStatementTimeoutError,
} from "@chatbotx.io/database/client"
import {
  CONTACT_AD_IDS_LIMIT,
  clampToRawHistory,
} from "@chatbotx.io/database/partials"
import {
  type AdStatsRange,
  contactReferralEventRepository,
  type LatestAdTouchPin,
  type LatestMetaAdTouch,
  pendingAdClickRepository,
  type RecentAd,
} from "@chatbotx.io/database/repositories"
import type {
  ContactInboxReferral,
  ContactReferralEventProvider,
} from "@chatbotx.io/database/schema"
import { setLocalStatementTimeout } from "@chatbotx.io/database/statement-timeout"
import {
  getDefaultAdsAnalyticsRange,
  parseAnalyticsDateRange,
  resolveTimezone,
} from "../ads-analytics/date-range"
import { verifyReaderParity } from "../ads-conversion/reader-parity"
import {
  type ContactActivityEntry,
  contactActivityService,
} from "../contact-activity"
import { readWebClickIds } from "../contact-activity/web-source"
import { isHistoryReady } from "../conversions/history-readiness"
import { reportTimeoutException } from "../errors"
import { logger } from "../logger"
import type { IdLabel } from "../select-labels-by-ids"
import {
  type AdTouchValues,
  type ReferralOccurrence,
  toAdClickActivityEntries,
  toAdTouches,
  toWebClickTouch,
} from "./ad-touch"

/** An ad report scans every touch in its range, so it is cut off at this. */
const AD_STATS_STATEMENT_TIMEOUT = "15s"

/** One export page of ad id lists is a quick indexed read; cut it off at this. */
const AD_IDS_PAGE_STATEMENT_TIMEOUT = "15s"

export type AdStats = {
  adId: string
  title: string | null
  /** Contacts that came from this ad at least once in the range. */
  anyTouchContacts: number
  /** Contacts whose first ad in the range was this one. */
  firstTouchContacts: number
  leads: number
  purchases: number
  /** Value of the conversions credited to this ad, per currency. */
  revenue: { currency: string | null; amount: string }[]
}

/** "Headline (id)" when the ad has a known headline, else the bare id. */
export const formatAdLabel = (ad: Pick<RecentAd, "adId" | "title">): string =>
  ad.title ? `${ad.title} (${ad.adId})` : ad.adId

class ContactReferralEventService {
  /**
   * Appends every ad touch `referral` carries, and marks the contact as having
   * clicked each ad for the "Clicked ad" filter. Idempotent per touch (webhook
   * retry, repeat profile lookup). A failure throws; `updateTracking` contains
   * it so the message carrying the referral is never failed by this log.
   * Returns the activity it recorded, so a caller that needs it (the contact's
   * origin) does not parse the referral a second time.
   */
  async recordAdTouches(
    input: {
      workspaceId: string
      contactId: string
      contactInboxId: string
      channel: string
      referral: ContactInboxReferral | null | undefined
      occurrence: ReferralOccurrence
    },
    tx: DatabaseClient = db,
  ): Promise<ContactActivityEntry[]> {
    return await this.recordTouches(
      {
        ...input,
        touches: toAdTouches(input.referral, input.occurrence),
        pendingSourceId: input.occurrence.eventKey,
      },
      tx,
    )
  }

  /**
   * Logs the ad click ids of a webchat visitor's landing page (`gclid`,
   * `wbraid`, `gbraid`, `fbclid`, `ttclid`) as "Ad unknown" touches, in the
   * caller's transaction. Only the page the widget loaded on is read: a
   * visitor who browsed on first has no click id there. Docs only, not
   * checked on a real payload. Never throws.
   */
  async recordWebClick(
    input: {
      workspaceId: string
      contactId: string
      contactInboxId: string
      pageUrl: string | null | undefined
      occurredAt: Date
    },
    tx: DatabaseClient = db,
  ): Promise<ContactActivityEntry[]> {
    const { pageUrl } = input
    if (!pageUrl) {
      return []
    }
    const clicks = readWebClickIds(pageUrl, (dropped) => {
      logger.warn(
        { workspaceId: input.workspaceId, ...dropped },
        "Webchat click id not recorded: value too long or unsafe",
      )
    })
    if (clicks.length === 0) {
      return []
    }
    const touches = clicks.map((click) =>
      toWebClickTouch(click, { pageUrl, occurredAt: input.occurredAt }),
    )
    // Secondary to the guest and its message (as `recordAdTouchesContained`):
    // a savepoint, so a failed log never fails the caller's transaction. Only
    // the error's name is logged: its text holds the click id.
    try {
      return await tx.transaction((savepoint) =>
        this.recordTouches(
          { ...input, channel: "webchat", touches },
          savepoint,
        ),
      )
    } catch (error) {
      logger.error(
        {
          errName: error instanceof Error ? error.name : "NonError",
          workspaceId: input.workspaceId,
          contactInboxId: input.contactInboxId,
        },
        "Could not record the webchat ad click",
      )
      return []
    }
  }

  /** Appends `touches` as `ad` rows and records their "Clicked ad" activity. */
  async recordTouches(
    input: {
      workspaceId: string
      contactId: string
      contactInboxId: string
      channel: string
      touches: AdTouchValues[]
      /** The carrying message's id: its pending copy of the click is done. */
      pendingSourceId?: string
    },
    tx: DatabaseClient = db,
  ): Promise<ContactActivityEntry[]> {
    const { touches } = input
    // Only a touch the dedup key did not already have is new: a retry or a
    // concurrent duplicate logs no second activity.
    const inserted: AdTouchValues[] = []
    for (const touch of touches) {
      const row = await contactReferralEventRepository.insertIgnoreDuplicate(
        {
          ...touch,
          workspaceId: input.workspaceId,
          contactId: input.contactId,
          contactInboxId: input.contactInboxId,
          channel: input.channel,
          type: "ad",
        },
        tx,
      )
      if (row) {
        inserted.push(touch)
      }
    }

    const entries = toAdClickActivityEntries(inserted, input.contactId)
    await contactActivityService.record({
      entries,
      tx,
      workspaceId: input.workspaceId,
    })

    // The click is logged: the pending copy of a message-carried click is done.
    // Same transaction, so the touch and the removal commit together.
    if (touches.length > 0 && input.pendingSourceId) {
      await pendingAdClickRepository.deleteBySource(
        {
          contactInboxId: input.contactInboxId,
          sourceId: input.pendingSourceId,
        },
        tx,
      )
    }
    return entries
  }

  /**
   * Ads the workspace's contacts came from lately, newest first. Bounded: only
   * the newest touches are looked at (see `RECENT_AD_TOUCH_SCAN_LIMIT`).
   */
  async listRecentAds(
    input: Pick<
      Parameters<typeof contactReferralEventRepository.listRecentAds>[0],
      "workspaceId" | "limit" | "search" | "provider"
    >,
    tx: DatabaseClient = db,
  ): Promise<RecentAd[]> {
    return await contactReferralEventRepository.listRecentAds(input, tx)
  }

  /**
   * A name for each ad id a filter references. An ad that is no longer among
   * the recent ones is still a valid reference, so it is named by its id
   * rather than reported missing.
   */
  async listLabelsByIds(
    input: { workspaceId: string; ids: string[] },
    tx: DatabaseClient = db,
  ): Promise<IdLabel[]> {
    if (input.ids.length === 0) {
      return []
    }

    const recent = await contactReferralEventRepository.listRecentAds(
      {
        workspaceId: input.workspaceId,
        adIds: input.ids,
        limit: input.ids.length,
      },
      tx,
    )
    const titleByAdId = new Map(recent.map((ad) => [ad.adId, ad.title]))
    return input.ids.map((id) => ({
      id,
      name: formatAdLabel({ adId: id, title: titleByAdId.get(id) ?? null }),
    }))
  }

  /**
   * Per-ad report over a date range: contacts reached, first-touch contacts and
   * the conversions credited to the ad's touches. `from`/`to` are day keys in
   * the viewer's `tz`, resolved and capped like every other Ads report.
   * Conversions are the Meta ones linked to a touch
   * (`AdsConversionEvent.referralEventId`), so a conversion recorded before
   * touches were logged is not counted here.
   */
  async getAdStats(input: {
    workspaceId: string
    /** Day key; defaults to the last 7 days ending today in `tz`. */
    from?: string
    to?: string
    tz?: string
    channel?: string
    limit: number
  }): Promise<AdStats[]> {
    const tz = resolveTimezone(input.tz ?? "")
    const defaults = getDefaultAdsAnalyticsRange(new Date(), tz)
    const { since, until } = parseAnalyticsDateRange({
      from: input.from ?? defaults.from,
      to: input.to ?? defaults.to,
      tz,
    })
    const range = {
      workspaceId: input.workspaceId,
      since,
      until,
      channel: input.channel,
      limit: input.limit,
    }

    try {
      return await db.transaction(async (tx) => {
        await setLocalStatementTimeout(tx, AD_STATS_STATEMENT_TIMEOUT)
        return await this.buildAdStats(range, tx)
      })
    } catch (error) {
      throw isStatementTimeoutError(error) ? reportTimeoutException() : error
    }
  }

  /**
   * The conversions credited to the ads' touches. The working table keeps only
   * the last days; once the history is complete they come from there (13
   * months, `since` moved up to its start) plus the still-pending rows.
   */
  private async readLinkedConversions(
    input: AdStatsRange & { adIds: string[] },
    tx: DatabaseClient,
  ) {
    if (!(await isHistoryReady("adsConversion"))) {
      return await contactReferralEventRepository.aggregateMetaLinkedConversions(
        input,
        tx,
      )
    }
    // One range for the history read, the pending rows and the comparison: the
    // part of the request inside the raw history.
    const range = { ...input, since: clampToRawHistory(input.since) }
    const history =
      await contactReferralEventRepository.aggregateMetaLinkedConversionsFromHistory(
        range,
        tx,
      )
    const pending =
      await contactReferralEventRepository.aggregateMetaLinkedConversions(
        { ...range, onlyPending: true },
        tx,
      )
    const conversions = [...history, ...pending]
    verifyReaderParity({
      reader: "adStatsConversions",
      workspaceId: input.workspaceId,
      history: conversions,
      // Off the request path, under the same statement timeout as the request.
      legacy: () =>
        db.transaction(async (legacyTx) => {
          await setLocalStatementTimeout(legacyTx, AD_STATS_STATEMENT_TIMEOUT)
          return await contactReferralEventRepository.aggregateMetaLinkedConversions(
            range,
            legacyTx,
          )
        }),
      keyOf: (row) => `${row.adId}|${row.eventType}|${row.currency ?? ""}`,
      amountsOf: (row) => [row.count, Number(row.amount)],
    })

    return conversions
  }

  private async buildAdStats(
    input: AdStatsRange & { limit: number },
    tx: DatabaseClient,
  ): Promise<AdStats[]> {
    const touchStats =
      await contactReferralEventRepository.aggregateAdTouchStats(input, tx)
    const linkedInput = { ...input, adIds: touchStats.map((row) => row.adId) }
    const conversions = await this.readLinkedConversions(linkedInput, tx)
    const conversionsByAd = Map.groupBy(conversions, (item) => item.adId)

    return touchStats.map((row) => {
      const credited = { leads: 0, purchases: 0 }
      const revenue: AdStats["revenue"] = []
      for (const item of conversionsByAd.get(row.adId) ?? []) {
        if (item.eventType === "lead") {
          credited.leads += item.count
        } else if (item.eventType === "purchase") {
          credited.purchases += item.count
          if (item.amount !== "0") {
            revenue.push({ currency: item.currency, amount: item.amount })
          }
        }
      }
      return {
        adId: row.adId,
        title: row.title,
        anyTouchContacts: row.anyTouchContacts,
        firstTouchContacts: row.firstTouchContacts,
        ...credited,
        revenue,
      }
    })
  }

  /**
   * Distinct ad ids (across inboxes, oldest touch first, at most
   * `CONTACT_AD_IDS_LIMIT` each) for a page of contacts in one query. A contact
   * with no ad touch is absent from the map. The query aggregates every touch
   * of those contacts before the cap applies, so it runs under a statement
   * timeout: a runaway page fails the caller (the export job) instead of
   * holding a connection.
   */
  async listAdIdsByContacts(input: {
    workspaceId: string
    contactIds: string[]
  }): Promise<Map<string, string[]>> {
    return await db.transaction(async (tx) => {
      await setLocalStatementTimeout(tx, AD_IDS_PAGE_STATEMENT_TIMEOUT)
      return await contactReferralEventRepository.listAdIdsByContacts(
        { ...input, limitPerContact: CONTACT_AD_IDS_LIMIT },
        tx,
      )
    })
  }

  /** Distinct ad ids of a contact (across its inboxes), oldest touch first. */
  async listAdIds(
    input: { workspaceId: string; contactId: string; limit: number },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    return await contactReferralEventRepository.listAdIdsByContact(input, tx)
  }

  /** When the contact last arrived through an ad on this inbox; null if never logged. */
  async findLatestAdTouchAt(
    input: { workspaceId: string; contactId: string; contactInboxId: string },
    tx: DatabaseClient = db,
  ): Promise<Date | null> {
    return await contactReferralEventRepository.findLatestAdTouchAt(input, tx)
  }

  /**
   * The contact's newest Meta paid-ad touch on this inbox (time and ad copy),
   * whether or not it carries an ad id; null if never logged.
   */
  async findLatestMetaAdTouch(
    input: {
      workspaceId: string
      contactId: string
      contactInboxId: string
      provider?: "meta" | "tiktok"
    },
    tx: DatabaseClient = db,
  ): Promise<LatestMetaAdTouch | null> {
    return await contactReferralEventRepository.findLatestMetaAdTouch(input, tx)
  }

  /**
   * The id of the ad touch a conversion is credited to, to link it for
   * reporting. Attribution itself is unchanged: this only names the touch.
   */
  async findAttributedTouchId(
    input: {
      workspaceId: string
      contactInboxId: string | null | undefined
      provider: ContactReferralEventProvider
      clickId?: string | null
      adId?: string | null
    },
    tx: DatabaseClient = db,
  ): Promise<string | null> {
    if (!input.contactInboxId) {
      return null
    }

    return await contactReferralEventRepository.findLatestAdTouchId(
      { ...input, contactInboxId: input.contactInboxId },
      tx,
    )
  }

  /**
   * `findAttributedTouchId` for many conversions in one query; the map is keyed
   * by `latestAdTouchKey(pin)`.
   */
  async findAttributedTouchIds(
    input: {
      workspaceId: string
      provider: ContactReferralEventProvider
      pins: LatestAdTouchPin[]
    },
    tx: DatabaseClient = db,
  ): Promise<Map<string, string>> {
    return await contactReferralEventRepository.findLatestAdTouchIds(input, tx)
  }
}

export const contactReferralEventService = new ContactReferralEventService()
