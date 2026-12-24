import { db, isUniqueViolationError } from "@chatbotx.io/database/client"
import {
  ADS_COST_ENTRY_MAX_DAYS,
  type AdsTrackingLinkNetwork,
  adsTrackingLinkAdKey,
  isPositiveBigint,
} from "@chatbotx.io/database/partials"
import {
  adsCostEntryRepository,
  adsTrackingLinkRepository,
} from "@chatbotx.io/database/repositories/ads-tracking-link"
import type {
  AdsCostEntryModel,
  AdsTrackingLinkModel,
  InboxWithIntegrations,
} from "@chatbotx.io/database/types"
import { enqueueAdsAttributionRecountForTouches } from "../ads-attribution/recount-enqueue"
import type { ContactActivityEntry } from "../contact-activity/service"
import type { AdTouchValues } from "../contact-referral-event/ad-touch"
import { contactReferralEventService } from "../contact-referral-event/service"
import { inboxService } from "../inbox/service"
import { buildInboxLink } from "../inbox/utils"
import { logger } from "../logger"
import { decodeTrackingLinkRef, encodeRef } from "../referral/utils"
import {
  costInRange,
  daysInclusive,
  daysOverlap,
  fromMinorUnits,
  toMinorUnits,
} from "./cost-split"
import { adsTrackingLinkException } from "./errors"
import {
  type CostEntry,
  type CreateCostEntryInput,
  type CreateTrackingLinkInput,
  MAX_TRACKING_LINKS,
  type TrackingLink,
  trackingLinkChannels,
  type UpdateTrackingLinkInput,
} from "./schema"
import { ZALO_DEFAULT_GREETING } from "./zalo-link"

const NAME_CONSTRAINT = "AdsTrackingLink_workspaceId_name_key"

/** Who made a write: a member, or an API token (no member). */
export type TrackingLinkEditor = { userId: string | null }

/** The link of `link` to `inbox`; null when the inbox cannot carry one. */
function linkUrlOf(
  linkId: string,
  inbox: InboxWithIntegrations | undefined,
  greeting: string | null,
): string | null {
  if (!(inbox && trackingLinkChannels.safeParse(inbox.channel).success)) {
    return null
  }
  // No channel of `trackingLinkChannels` uses the app URL (only webchat does).
  return (
    buildInboxLink(
      "",
      inbox,
      { type: "tracking-link", trackingLinkId: linkId },
      greeting,
    ) ?? null
  )
}

function toTrackingLink(
  link: AdsTrackingLinkModel,
  inbox: InboxWithIntegrations | undefined,
): TrackingLink {
  return {
    id: link.id,
    name: link.name,
    campaignName: link.campaignName,
    network: link.network,
    inboxId: link.inboxId,
    inboxName: inbox?.name ?? null,
    channel: inbox?.channel ?? "",
    adKey: adsTrackingLinkAdKey(link.id),
    ref: encodeRef({ type: "tracking-link", trackingLinkId: link.id }),
    greeting: link.greeting,
    url: linkUrlOf(link.id, inbox, link.greeting),
    createdAt: link.createdAt.toISOString(),
    updatedAt: link.updatedAt.toISOString(),
  }
}

const touchDedupKey = (trackingLinkId: string, eventKey: string): string =>
  `link:${trackingLinkId}:${eventKey}`

const toCostEntry = (entry: AdsCostEntryModel): CostEntry => ({
  id: entry.id,
  trackingLinkId: entry.trackingLinkId,
  fromDate: entry.fromDate,
  toDate: entry.toDate,
  amount: fromMinorUnits(entry.amountMinor, entry.currency),
  currency: entry.currency,
  createdAt: entry.createdAt.toISOString(),
})

const inboxesById = async (
  workspaceId: string,
): Promise<Map<string, InboxWithIntegrations>> =>
  new Map(
    (await inboxService.listWithIntegrationsByWorkspace(workspaceId)).map(
      (inbox) => [inbox.id, inbox],
    ),
  )

/** Maps a duplicate name to `trackingLinkNameTaken`; rethrows anything else. */
const rethrowNameTaken = (error: unknown): never => {
  if (isUniqueViolationError(error, NAME_CONSTRAINT)) {
    throw adsTrackingLinkException("nameTaken")
  }
  throw error
}

class AdsTrackingLinkService {
  /**
   * A link for an ad of a network we cannot read: the seller names the ad and
   * picks the inbox; the customer who arrives through the link counts as
   * "from this ad". Refused for an inbox that cannot carry a ref.
   */
  async create(
    input: CreateTrackingLinkInput & { workspaceId: string },
    editor: TrackingLinkEditor,
  ): Promise<TrackingLink> {
    const inbox = await inboxService.findWithIntegrations({
      where: { id: input.inboxId, workspaceId: input.workspaceId },
    })
    if (!inbox) {
      throw adsTrackingLinkException("inboxNotFound")
    }
    // Telegram Ads links only to a channel or bot on Telegram
    // (ads.telegram.org/guidelines; docs only, not checked on a real ad).
    if (input.network === "telegram" && inbox.channel !== "telegram") {
      throw adsTrackingLinkException("telegramNeedsBot")
    }
    // A probe id: whether this inbox can build a link at all (link-moi-2).
    if (!linkUrlOf("1", inbox, null)) {
      throw adsTrackingLinkException("channelUnsupported")
    }
    if (input.greeting !== undefined && inbox.channel !== "zalo") {
      throw adsTrackingLinkException("greetingNeedsZalo")
    }
    const link = await db
      .transaction(async (tx) => {
        await adsTrackingLinkRepository.lockCreation(input.workspaceId, tx)
        const count = await adsTrackingLinkRepository.countInWorkspace(
          input.workspaceId,
          tx,
        )
        if (count >= MAX_TRACKING_LINKS) {
          throw adsTrackingLinkException("tooManyLinks")
        }
        return await adsTrackingLinkRepository.insert(
          {
            workspaceId: input.workspaceId,
            inboxId: inbox.id,
            network: input.network,
            name: input.name,
            campaignName: input.campaignName ?? null,
            greeting:
              inbox.channel === "zalo"
                ? (input.greeting ?? ZALO_DEFAULT_GREETING)
                : null,
            createdById: editor.userId,
          },
          tx,
        )
      })
      .catch(rethrowNameTaken)
    return toTrackingLink(link, inbox)
  }

  /** Every link of the workspace (at most {@link MAX_TRACKING_LINKS}), newest first. */
  async list(input: { workspaceId: string }): Promise<TrackingLink[]> {
    const [links, inboxes] = await Promise.all([
      adsTrackingLinkRepository.list({
        workspaceId: input.workspaceId,
        limit: MAX_TRACKING_LINKS,
      }),
      inboxesById(input.workspaceId),
    ])
    return links.map((link) => toTrackingLink(link, inboxes.get(link.inboxId)))
  }

  /**
   * Renames the ad or its campaign, or changes a Zalo link's greeting. Its
   * network and inbox never change: its clicks would move.
   */
  async update(
    input: UpdateTrackingLinkInput & { workspaceId: string },
  ): Promise<TrackingLink> {
    const current = await adsTrackingLinkRepository.find({
      workspaceId: input.workspaceId,
      id: input.id,
    })
    if (!current) {
      throw adsTrackingLinkException("trackingLinkNotFound")
    }
    const inbox = await inboxService.findWithIntegrations({
      where: { id: current.inboxId, workspaceId: input.workspaceId },
    })
    if (input.greeting !== undefined && inbox?.channel !== "zalo") {
      throw adsTrackingLinkException("greetingNeedsZalo")
    }
    const link = await adsTrackingLinkRepository
      .update({
        workspaceId: input.workspaceId,
        id: input.id,
        set: {
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.campaignName === undefined
            ? {}
            : { campaignName: input.campaignName }),
          ...(input.greeting === undefined ? {} : { greeting: input.greeting }),
        },
      })
      .catch(rethrowNameTaken)
    if (!link) {
      throw adsTrackingLinkException("trackingLinkNotFound")
    }
    return toTrackingLink(link, inbox)
  }

  /**
   * Deletes the link and its cost entries. Clicks already logged stay in the
   * reports under its ad key, without a name; the link stops counting new ones.
   */
  async delete(input: { workspaceId: string; id: string }): Promise<void> {
    if (!(await adsTrackingLinkRepository.delete(input))) {
      throw adsTrackingLinkException("trackingLinkNotFound")
    }
  }

  /**
   * Adds money spent on a link's ad over whole days of the workspace
   * timezone. Refused when another entry of the link covers one of the days,
   * or is in another currency. The link row is locked, so two concurrent
   * entries cannot both pass the overlap check.
   */
  async createCostEntry(
    input: CreateCostEntryInput & { workspaceId: string },
    editor: TrackingLinkEditor,
  ): Promise<CostEntry> {
    if (
      input.toDate < input.fromDate ||
      daysInclusive(input.fromDate, input.toDate) > ADS_COST_ENTRY_MAX_DAYS
    ) {
      throw adsTrackingLinkException("invalidDates")
    }
    const amountMinor = toMinorUnits(input.amount, input.currency)
    if (amountMinor === null || amountMinor <= 0n) {
      throw adsTrackingLinkException("invalidAmount")
    }
    const entry = await db.transaction(async (tx) => {
      const link = await adsTrackingLinkRepository.find(
        {
          workspaceId: input.workspaceId,
          id: input.trackingLinkId,
          lock: true,
        },
        tx,
      )
      if (!link) {
        throw adsTrackingLinkException("trackingLinkNotFound")
      }
      const existing = await adsCostEntryRepository.list(
        { workspaceId: input.workspaceId, trackingLinkIds: [link.id] },
        tx,
      )
      if (existing.some((other) => other.currency !== input.currency)) {
        throw adsTrackingLinkException("currencyMismatch")
      }
      if (existing.some((other) => daysOverlap(other, input))) {
        throw adsTrackingLinkException("overlap")
      }
      return await adsCostEntryRepository.insert(
        {
          workspaceId: input.workspaceId,
          trackingLinkId: link.id,
          fromDate: input.fromDate,
          toDate: input.toDate,
          amountMinor,
          currency: input.currency,
          createdById: editor.userId,
        },
        tx,
      )
    })
    return toCostEntry(entry)
  }

  /** The cost entries of one link, oldest first. */
  async listCostEntries(input: {
    workspaceId: string
    trackingLinkId: string
  }): Promise<CostEntry[]> {
    const link = await adsTrackingLinkRepository.find({
      workspaceId: input.workspaceId,
      id: input.trackingLinkId,
    })
    if (!link) {
      throw adsTrackingLinkException("trackingLinkNotFound")
    }
    const entries = await adsCostEntryRepository.list({
      workspaceId: input.workspaceId,
      trackingLinkIds: [link.id],
    })
    return entries.map(toCostEntry)
  }

  async deleteCostEntry(input: {
    workspaceId: string
    id: string
  }): Promise<void> {
    if (!(await adsCostEntryRepository.delete(input))) {
      throw adsTrackingLinkException("costEntryNotFound")
    }
  }

  /**
   * The workspace's links of the networks asked for, with the cost of each
   * that falls on `[firstDay, lastDay]` (workspace days), for the Ads report.
   * A link without an entry in the range has no cost (null), never 0.
   */
  async listReportLinks(input: {
    workspaceId: string
    networks: readonly AdsTrackingLinkNetwork[]
    firstDay: string
    lastDay: string
  }): Promise<
    {
      link: AdsTrackingLinkModel
      cost: { currency: string; amountMinor: bigint } | null
    }[]
  > {
    if (input.networks.length === 0) {
      return []
    }
    const links = (
      await adsTrackingLinkRepository.list({
        workspaceId: input.workspaceId,
        limit: MAX_TRACKING_LINKS,
      })
    ).filter((link) => input.networks.includes(link.network))
    const entries = await adsCostEntryRepository.list({
      workspaceId: input.workspaceId,
      trackingLinkIds: links.map((link) => link.id),
      firstDay: input.firstDay,
      lastDay: input.lastDay,
    })
    const costs = new Map<string, { currency: string; amountMinor: bigint }>()
    for (const entry of entries) {
      const part = costInRange(entry, input)
      const found = costs.get(entry.trackingLinkId)
      costs.set(entry.trackingLinkId, {
        currency: entry.currency,
        amountMinor: (found?.amountMinor ?? 0n) + part,
      })
    }
    return links.map((link) => ({ link, cost: costs.get(link.id) ?? null }))
  }

  /**
   * A customer arrived through a tracking link (ref `at_<code>`): logs an
   * `ad` touch of the link's network with the ad key `at:<id>`, so the
   * reports, the facts and the clicked-ad filter count them as "from this
   * ad", then recounts what the touch can now be credited with. A link of
   * another workspace, or one deleted, logs nothing. `eventKey` (the carrying
   * message id, else the event time) makes a retry idempotent.
   */
  async recordClick(input: {
    workspaceId: string
    contactId: string
    contactInboxId: string
    /** The inbox the ref arrived on; a link only counts on its own inbox. */
    inboxId: string
    channel: string
    trackingLinkId: string
    ref: string
    occurredAt: Date
    eventKey: string
  }): Promise<ContactActivityEntry[]> {
    // A crafted ref can decode to an id outside the bigint range.
    if (!isPositiveBigint(input.trackingLinkId)) {
      return []
    }
    const link = await adsTrackingLinkRepository.find({
      workspaceId: input.workspaceId,
      id: input.trackingLinkId,
    })
    if (!link) {
      logger.warn(
        {
          workspaceId: input.workspaceId,
          trackingLinkId: input.trackingLinkId,
        },
        "Tracking link ref: link not in workspace",
      )
      return []
    }
    // A ref is not signed: one typed into another inbox (or the webchat) of
    // the same workspace must not credit this link.
    if (link.inboxId !== input.inboxId) {
      logger.warn(
        {
          workspaceId: input.workspaceId,
          trackingLinkId: input.trackingLinkId,
          inboxId: input.inboxId,
        },
        "Tracking link ref: arrived on another inbox",
      )
      return []
    }
    const touch: AdTouchValues = {
      provider: link.network,
      occurredAt: input.occurredAt,
      adId: adsTrackingLinkAdKey(link.id),
      campaignId: null,
      adGroupId: null,
      clickIdType: null,
      clickId: null,
      ref: input.ref,
      source: "trackingLink",
      sourceUrl: null,
      metadata: { adTitle: link.name },
      dedupKey: touchDedupKey(link.id, input.eventKey),
    }
    const entries = await db.transaction((tx) =>
      contactReferralEventService.recordTouches(
        {
          workspaceId: input.workspaceId,
          contactId: input.contactId,
          contactInboxId: input.contactInboxId,
          channel: input.channel,
          touches: [touch],
        },
        tx,
      ),
    )
    // Recount only when the deduped insert really inserted the touch (a
    // repeat read of the same click, e.g. every later Zalo lookup, inserts
    // nothing and must not queue a useless historical recount). A recount lost
    // to a crash between the commit and this enqueue is accepted.
    if (entries.length > 0) {
      await enqueueAdsAttributionRecountForTouches({
        workspaceId: input.workspaceId,
        contactId: input.contactId,
        contactInboxId: input.contactInboxId,
        touches: [{ occurredAt: touch.occurredAt }],
      })
    }
    return entries
  }

  /** Whether a lookup of the contact's carried ref could count for this inbox. */
  hasLinkOnInbox(input: {
    workspaceId: string
    inboxId: string
  }): Promise<boolean> {
    return adsTrackingLinkRepository.existsForInbox(input)
  }

  /**
   * The click of a ref a channel can only read through an API lookup (Zalo
   * `dynamic_param`, the user's LAST value: the same ref comes back on every
   * later lookup). The lookup has no event time and no carrying message, so
   * the touch is keyed by the contact inbox: a link counts once per contact
   * inbox, a repeat read of the old value logs nothing, and the same link
   * clicked again by the same contact is not counted twice (as for Google's
   * reader, only the value last seen is known). Anything that is not a
   * tracking-link ref is ignored.
   */
  async recordLookedUpClick(input: {
    workspaceId: string
    contactId: string
    contactInboxId: string
    inboxId: string
    channel: string
    ref: string
  }): Promise<void> {
    const trackingLinkId = decodeTrackingLinkRef(input.ref)
    if (trackingLinkId === null) {
      return
    }
    // No pre-check: the deduped insert decides. A repeat (or a concurrent
    // second lookup) inserts nothing, so `recordClick` logs no activity and
    // enqueues no recount.
    await this.recordClick({
      ...input,
      trackingLinkId,
      occurredAt: new Date(),
      eventKey: `lookup:${input.contactInboxId}`,
    })
  }
}

export const adsTrackingLinkService = new AdsTrackingLinkService()
