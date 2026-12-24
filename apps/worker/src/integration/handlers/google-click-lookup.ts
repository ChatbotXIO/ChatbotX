import {
  claimGoogleClickLookup,
  contactInboxService,
  enqueueAdsAttributionRecountForTouches,
  GOOGLE_CLICK_LOOKUP_TIMEOUT_MS,
  integrationGoogleAdsService,
  isGoogleClickLookupCandidate,
  markGoogleClickLookupDone,
} from "@chatbotx.io/business"
import { adsTrackingLinkService } from "@chatbotx.io/business/ads-tracking-link"
import type { ContactInboxModel, InboxModel } from "@chatbotx.io/database/types"
import { toLogSafeError } from "@chatbotx.io/logger"
import type { IncomingMessage, MessageReferral } from "@chatbotx.io/sdk"
import {
  resolveGoogleClickCaptureSource,
  withoutRepeatedGoogleClick,
} from "@chatbotx.io/utils/google-click"
import { logger } from "../../lib/logger"
import { resolveIntegrationContextFromContactInbox } from "../../services/integrations"

type GoogleClickLookupInput = {
  inbox: InboxModel
  contactInbox: ContactInboxModel
  incomingMessage: IncomingMessage
}

/**
 * Reads the Google click of an EXISTING contact on a channel that only exposes
 * it through an API call (see `click-lookup.ts` for the gating policy) and
 * persists it right away, independent of whether the message is new. Never
 * throws: the message must be stored whatever happens here, and a failed
 * attempt is retried by a later message once its backoff expires.
 */
export const lookupAndPersistGoogleClick = async (
  input: GoogleClickLookupInput,
): Promise<void> => {
  const { inbox, contactInbox, incomingMessage } = input
  if (
    !isGoogleClickLookupCandidate({
      channel: inbox.channel,
      incomingMessage,
    })
  ) {
    return
  }

  try {
    // The claim comes first: it is one Redis call and bounds the database read
    // below to one per contact inbox per 5 minutes.
    if (!(await claimGoogleClickLookup(contactInbox.id))) {
      return
    }
    const [isGoogleAdsWorkspace, hasTrackingLink] = await Promise.all([
      integrationGoogleAdsService.hasIntegration(inbox.workspaceId),
      adsTrackingLinkService.hasLinkOnInbox({
        workspaceId: inbox.workspaceId,
        inboxId: inbox.id,
      }),
    ])
    // One profile call serves both readers of `dynamic_param`.
    if (!(isGoogleAdsWorkspace || hasTrackingLink)) {
      return
    }

    const { integration, ctx } =
      await resolveIntegrationContextFromContactInbox({
        workspaceId: inbox.workspaceId,
        contactInbox,
      })
    const profile = await integration.runChannelHandler(
      "contact",
      "getProfile",
      {
        ctx,
        data: {
          sourceId: contactInbox.sourceId,
          includeAvatar: false,
          includeProfileSnapshot: false,
          requestTimeoutMs: GOOGLE_CLICK_LOOKUP_TIMEOUT_MS,
        },
      },
    )

    // The channel returns the click it currently knows, which is the one
    // already stored on every message after the first: only a new click moves
    // `googleClickReceivedAt` forward.
    const referral = isGoogleAdsWorkspace
      ? withoutRepeatedGoogleClick(contactInbox.referral, profile.referral)
      : null
    if (referral && !(await persistLookedUpReferral(input, referral))) {
      return
    }
    if (
      hasTrackingLink &&
      !(await recordLookedUpTrackingLink({
        inbox,
        contactInbox,
        trackingLinkRef: profile.trackingLinkRef,
      }))
    ) {
      return
    }
    await markGoogleClickLookupDone(contactInbox.id)
  } catch (error) {
    logger.warn(
      {
        err: toLogSafeError(error),
        contactInboxId: contactInbox.id,
        channel: inbox.channel,
      },
      "lookupAndPersistGoogleClick: lookup failed, will retry on a later message",
    )
  }
}

/**
 * Counts the click of the tracking link a channel read from the contact's
 * last `dynamic_param` (Zalo; docs only, not checked on a real account). A
 * value already counted for this contact inbox logs nothing, so the old value
 * that comes back on every later lookup is not counted again. `false` when it
 * could not be saved (the caller leaves the session open for a later message).
 * The database error text embeds the query parameters (contact ids, ref, ad
 * title), so only its type is logged, never the error.
 */
const recordLookedUpTrackingLink = async ({
  inbox,
  contactInbox,
  trackingLinkRef,
}: Pick<GoogleClickLookupInput, "inbox" | "contactInbox"> & {
  trackingLinkRef: string | null | undefined
}): Promise<boolean> => {
  if (!trackingLinkRef) {
    return true
  }
  try {
    await adsTrackingLinkService.recordLookedUpClick({
      workspaceId: inbox.workspaceId,
      contactId: contactInbox.contactId,
      contactInboxId: contactInbox.id,
      inboxId: inbox.id,
      channel: inbox.channel,
      ref: trackingLinkRef,
    })
    return true
  } catch (error) {
    logger.warn(
      {
        errName: error instanceof Error ? error.name : "NonError",
        contactInboxId: contactInbox.id,
        channel: inbox.channel,
      },
      "lookupAndPersistGoogleClick: could not save the tracking link click, will retry on a later message",
    )
    return false
  }
}

/**
 * `false` when the click could not be saved. The database error text embeds the
 * query parameters (the click id), so only its type is logged, never the error.
 */
const persistLookedUpReferral = async (
  {
    inbox,
    contactInbox,
  }: Pick<GoogleClickLookupInput, "inbox" | "contactInbox">,
  referral: MessageReferral,
): Promise<boolean> => {
  let touches: { occurredAt: Date }[] = []
  try {
    // Atomic: once the click is in the snapshot a later lookup no longer offers
    // it, so it must reach the log in the same commit.
    await contactInboxService.updateTrackingAtomic({
      contactInboxId: contactInbox.id,
      contactId: contactInbox.contactId,
      workspaceId: inbox.workspaceId,
      data: { referral },
      // The click id keys the touch; a profile lookup has no carrying event.
      referralOccurrence: { occurredAt: new Date() },
      onAdActivity: (entries) => {
        touches = entries
      },
    })
  } catch (error) {
    logger.warn(
      {
        errName: error instanceof Error ? error.name : "NonError",
        contactInboxId: contactInbox.id,
        channel: inbox.channel,
      },
      "lookupAndPersistGoogleClick: could not save the click, will retry on a later message",
    )
    return false
  }
  // The touch is committed, at the click's own time: a message already stored
  // after it may now be credited to it.
  await enqueueAdsAttributionRecountForTouches({
    workspaceId: inbox.workspaceId,
    contactId: contactInbox.contactId,
    contactInboxId: contactInbox.id,
    touches,
  })
  return true
}

/**
 * A contact created through the channel's profile call already had its click
 * read there: save it (after the contact commit, through the same safe path as
 * the lookup, so a failing query cannot leak the click id) and close the
 * session so the next message needs no second call. A failed save leaves the
 * session open for the existing-contact lookup. The marker is only written for
 * Google Ads workspaces (it is per contact inbox). Never throws.
 */
export const persistNewContactGoogleClick = async (props: {
  inbox: InboxModel
  contactInbox: ContactInboxModel
  referral: MessageReferral | null
  trackingLinkRef: string | null
}): Promise<void> => {
  const { inbox, contactInbox, referral, trackingLinkRef } = props
  if (resolveGoogleClickCaptureSource(inbox.channel) !== "profileLookup") {
    return
  }
  try {
    if (
      referral &&
      !(await persistLookedUpReferral({ inbox, contactInbox }, referral))
    ) {
      return
    }
    const [isGoogleAdsWorkspace, hasTrackingLink] = await Promise.all([
      integrationGoogleAdsService.hasIntegration(inbox.workspaceId),
      adsTrackingLinkService.hasLinkOnInbox({
        workspaceId: inbox.workspaceId,
        inboxId: inbox.id,
      }),
    ])
    if (
      hasTrackingLink &&
      !(await recordLookedUpTrackingLink({
        inbox,
        contactInbox,
        trackingLinkRef,
      }))
    ) {
      return
    }
    if (isGoogleAdsWorkspace || hasTrackingLink) {
      await markGoogleClickLookupDone(contactInbox.id)
    }
  } catch (error) {
    logger.warn(
      {
        err: toLogSafeError(error),
        contactInboxId: contactInbox.id,
        channel: inbox.channel,
      },
      "persistNewContactGoogleClick: skipped",
    )
  }
}
