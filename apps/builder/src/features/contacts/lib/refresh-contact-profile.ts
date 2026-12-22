import {
  type ContactAccessScope,
  type ContactProfileFetcher,
  type ContactProfileRefreshResult,
  contactInboxService,
  contactProfileRefreshService,
  contactService,
  type OnDemandProfileChannel,
  PROFILE_REFRESH_COOLDOWN_SECONDS,
} from "@chatbotx.io/business"
import { newestOnDemandInboxes } from "@chatbotx.io/business/contact-profile-rules"
import { maskContactEmailAndPhone } from "@chatbotx.io/business/contact-utils"
import { notFoundException } from "@chatbotx.io/business/errors"
import {
  type ChannelType,
  hasFactsWithProfileLookup,
  supportsProfileSnapshot,
} from "@chatbotx.io/database/partials"
import type { ContactInboxModel } from "@chatbotx.io/database/types"
import type { ContactProfileSnapshot } from "@chatbotx.io/sdk"
import {
  describeRecentProfileSnapshot,
  type ProfileSnapshotRefreshOutcome,
  recordProfileSnapshotFailure,
  refreshContactProfileSnapshot,
  storeFetchedProfileSnapshot,
} from "@chatbotx.io/variables/contact-profile-snapshot"
import type { RefreshContactProfileResult } from "../schema/action"
import type { RefreshProfileFacts } from "../schema/public/refresh-profile"
import { contactResource } from "../schema/resource"
import { profileFetcherFactories } from "./profile-fetcher-factories"

// Maps the channel-agnostic service result onto the builder's client
// contract. `channelNotCapable` is now produced by
// `contactProfileRefreshService.refresh` itself (the on-demand capability
// gate lives there, shared with the worker's inbound `channelApi` fetch).
const toClientResult = (
  result: ContactProfileRefreshResult,
  canViewEmailAndPhone: boolean,
): RefreshContactProfileResult => {
  switch (result.status) {
    case "updated": {
      const contact = contactResource.parse(result.contact)
      return {
        status: "updated",
        contact: canViewEmailAndPhone
          ? contact
          : maskContactEmailAndPhone(contact),
        language: result.language,
      }
    }
    case "skipped":
      return { status: "skipped", reason: result.reason }
    case "unavailable":
      return { status: "unavailable" }
    case "failed":
      return { status: "failed" }
    default: {
      const exhaustive: never = result
      return exhaustive
    }
  }
}

/**
 * The inbox whose channel facts (follows the business, follower count...) an
 * explicit refresh re-reads: the one the caller named when its channel has
 * facts, nothing when it has none (never a different connection). Only when no
 * inbox was named: the contact's newest connected inbox whose channel has them.
 */
const findProfileFactsInbox = async (input: {
  contactId: string
  /** The requested inbox as a full row; set only when the caller named it. */
  requestedRow?: ContactInboxModel
  /** The contact's connected inboxes that can look a profile up, newest first. */
  capableInboxes: Awaited<
    ReturnType<typeof contactInboxService.listByContactIdUncached>
  >
}): Promise<ContactInboxModel | undefined> => {
  const { contactId, requestedRow, capableInboxes } = input
  if (requestedRow) {
    return supportsProfileSnapshot(requestedRow.channel)
      ? requestedRow
      : undefined
  }
  const newest = capableInboxes.find((candidate) =>
    supportsProfileSnapshot(candidate.channel),
  )
  return newest
    ? await contactInboxService.findByUncached({
        where: { id: newest.id, contactId },
      })
    : undefined
}

const toClientFacts = (
  contactInboxId: string,
  outcome: ProfileSnapshotRefreshOutcome,
): RefreshProfileFacts | undefined => {
  switch (outcome.status) {
    case "updated":
    case "recentlyRefreshed":
      return {
        status: outcome.status,
        contactInboxId,
        followsBusiness: outcome.snapshot?.followsBusiness ?? null,
        followerCount: outcome.snapshot?.followerCount ?? null,
      }
    case "failed":
      return { status: "failed", contactInboxId }
    case "notSupported":
    case "notRefreshed":
      return
    default: {
      const exhaustive: never = outcome
      return exhaustive
    }
  }
}

export const refreshContactProfile = async (input: {
  workspaceId: string
  contactId: string
  /**
   * The inbox to look the profile up in. Omitted: the contact's newest
   * on-demand-capable one, or `channelNotCapable` when it has none.
   */
  contactInboxId?: string
  /** `explicit` is a member or API caller asking for the refresh. */
  mode?: "automatic" | "explicit"
  accessScope?: ContactAccessScope
  /** A member without `emailAndPhone` gets the returned contact masked. */
  canViewEmailAndPhone: boolean
}): Promise<RefreshContactProfileResult> => {
  const {
    workspaceId,
    contactId,
    contactInboxId,
    mode,
    accessScope,
    canViewEmailAndPhone,
  } = input

  // Authorization is the gate — a contact outside the workspace/scope
  // fails here and nothing else (inbox lookup, integration resolution,
  // Graph call) runs.
  await contactService.findByIdOrFail({
    workspaceId,
    id: contactId,
    accessScope,
  })

  const requestedRow = contactInboxId
    ? await contactInboxService.findByUncached({
        where: { id: contactInboxId, contactId },
      })
    : undefined
  // Uncached and with the inbox, so a disconnected one is left out.
  const connectedInboxes = contactInboxId
    ? undefined
    : await contactInboxService.listByContactIdUncached({
        workspaceId,
        contactId,
      })
  const capableInboxes = newestOnDemandInboxes(connectedInboxes ?? [])
  const contactInbox = requestedRow ?? capableInboxes[0]
  if (!contactInbox) {
    if (!contactInboxId) {
      return { status: "skipped", reason: "channelNotCapable" }
    }
    throw notFoundException("Contact inbox not found")
  }

  const channel = contactInbox.channel as ChannelType

  // Only a member or API caller asking: reads return the stored facts, so an
  // automatic refresh never calls the channel for them.
  const factsInbox =
    mode === "explicit"
      ? await findProfileFactsInbox({
          contactId,
          requestedRow,
          capableInboxes,
        })
      : undefined
  // A channel whose profile lookup answers the facts in the same response gets
  // them from that one call; any other facts fetch is its own, run alongside.
  const factsFromProfileLookup =
    factsInbox?.id === contactInbox.id &&
    hasFactsWithProfileLookup(contactInbox.channel)
  // Taken before the lookup: an event that lands while it runs is newer.
  const lookupStartedAt = new Date()
  let hasLookedUpProfile = false
  let fetchedFacts: ContactProfileSnapshot | null | undefined

  // Lazy: `profileFetcherFactories` is only defined for on-demand-capable
  // channels — this closure is only invoked by the service after it confirms
  // `hasOnDemandProfileApi(channel)`, so an unsupported channel never reaches
  // the (otherwise `undefined`) factory lookup.
  const fetchProfile: ContactProfileFetcher = async (options) => {
    hasLookedUpProfile = true
    const profile = await profileFetcherFactories[
      channel as OnDemandProfileChannel
    ]({
      workspaceId,
      inboxId: contactInbox.inboxId,
      sourceId: contactInbox.sourceId,
      // Only when asked: other lookups keep the payload they always had.
      ...(factsFromProfileLookup && { includeProfileSnapshot: true }),
    })(options)
    fetchedFacts = profile?.profileSnapshot ?? fetchedFacts
    return profile
  }

  // Shares one fetch between repeated clicks, and never throws.
  const separateFactsOutcome =
    factsInbox && !factsFromProfileLookup
      ? refreshContactProfileSnapshot({
          contactInbox: factsInbox,
          workspaceId,
          dedupeConcurrentFetches: true,
        })
      : undefined

  const result = await contactProfileRefreshService.refresh({
    workspaceId,
    contactId,
    contactInbox: {
      id: contactInbox.id,
      channel,
      contactId: contactInbox.contactId,
      language: contactInbox.language,
      sourceId: contactInbox.sourceId,
    },
    source: "channelApi",
    mode,
    accessScope,
    fetchProfile,
  })

  // The profile lookup carried the facts: store them (or say it failed). When it
  // did not run (cooling down), the facts are what the call that started the
  // cooldown stored: no channel call.
  const resolveLookupFacts = async (
    inbox: ContactInboxModel,
  ): Promise<ProfileSnapshotRefreshOutcome> => {
    if (!hasLookedUpProfile) {
      return await describeRecentProfileSnapshot({
        contactInbox: inbox,
        windowMs: PROFILE_REFRESH_COOLDOWN_SECONDS * 1000,
      })
    }
    if (!fetchedFacts) {
      // The lookup ran and gave no facts: remembered, so an immediate retry
      // that hits the cooldown reports it too.
      await recordProfileSnapshotFailure(inbox.id)
      return { status: "failed" }
    }
    return storeFetchedProfileSnapshot({
      contactInbox: inbox,
      snapshot: fetchedFacts,
      observedAt: lookupStartedAt,
    })
  }
  const profileFacts = factsInbox
    ? toClientFacts(
        factsInbox.id,
        await (separateFactsOutcome ?? resolveLookupFacts(factsInbox)),
      )
    : undefined
  return {
    ...toClientResult(result, canViewEmailAndPhone),
    ...(profileFacts && { profileFacts }),
  }
}
