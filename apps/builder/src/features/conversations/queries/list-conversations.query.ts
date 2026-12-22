import {
  type ConversationParticipantPreview,
  conversationService,
  listInboxPage,
  resolveContactAvatarUrl,
  tagService,
} from "@chatbotx.io/business"
import { resolveAdReferral } from "@chatbotx.io/business/ads-conversion/channel-fields"
import {
  maskContactEmailAndPhone,
  maskContactInboxIdentifier,
} from "@chatbotx.io/business/contact-utils"
import { notFoundException } from "@chatbotx.io/business/errors"
import { resolveGoogleAdsClick } from "@chatbotx.io/business/google-ads/click-fields"
import {
  contactInboxOperationalColumns,
  createMessageRepository,
  type InboxListAccess,
  recentParticipantsRelation,
} from "@chatbotx.io/database/repositories"
import type { ContactTagPreview } from "@chatbotx.io/database/repositories/tag"
import { userColumnsWithoutSecrets } from "@chatbotx.io/database/repositories/user-columns"
import type {
  ContactInboxOperationalModel,
  InboxModel,
} from "@chatbotx.io/database/types"
import { resolveConversationMessagingWindow } from "@chatbotx.io/sdk"
import {
  conversationKindOfSource,
  inboxStatuses,
} from "@chatbotx.io/utils/conversation"
import { resolveTiktokAdReferral } from "@chatbotx.io/utils/referral"
import { endOfHour } from "date-fns"
import {
  type AvatarFinalizer,
  createAvatarFinalizer,
} from "@/features/contacts/queries/avatar-finalizer"
import type { ListConversationsRequest } from "@/features/conversations/schema/query"
import { invalidCursorException } from "@/lib/pagination/cursor-validation"
import {
  compactReviewOf,
  fullReviewOf,
  loadPageReviews,
} from "../lib/conversation-review"
import { decodeInboxCursor, encodeInboxCursor } from "../lib/inbox-cursor"
import { mapConversationParticipants } from "../lib/map-participants"
import { ROW_TAG_PREVIEW_LIMIT } from "../lib/tag-preview"
import type {
  ConversationCompactContactInboxResource,
  ConversationContactInboxResource,
  FindConversationRequest,
  FindConversationResponse,
  ListConversationsCompactResponse,
  ListConversationsResponse,
} from "../schema/resource"
import { resolveLastMessageSinceTime } from "./last-message-window"

const DEFAULT_PER_PAGE = 20

// Shared by BOTH conversation query paths (`listConversations` and
// `findConversation`) so a raw `contactInbox.referral` — an arbitrary webhook
// payload — never reaches the oRPC response and both paths produce the exact
// same `conversationContactInboxResource` shape (output validation requires
// this). The explicit projection keeps internal jsonb columns out of the
// response object entirely rather than relying on output validation to strip them.
const resolveContactInboxMessagingWindow = (
  contactInbox: ContactInboxOperationalModel,
  conversationSourceId: string | null,
) =>
  resolveConversationMessagingWindow({
    channel: contactInbox.channel,
    sourceId: conversationSourceId,
    lastIncomingMessageAt: contactInbox.lastIncomingMessageAt,
  })

const mapConversationContactInbox = (
  rawContactInbox: ContactInboxOperationalModel & { inbox: InboxModel },
  conversationSourceId: string | null,
  canViewEmailAndPhone: boolean,
) => {
  // The channel id of WhatsApp / voice / smtp IS a phone number or an email
  // address: hidden with them, here, for every payload this mapper feeds.
  const contactInbox = canViewEmailAndPhone
    ? rawContactInbox
    : maskContactInboxIdentifier(rawContactInbox)
  return {
    messagingWindow: resolveContactInboxMessagingWindow(
      contactInbox,
      conversationSourceId,
    ),
    id: contactInbox.id,
    contactId: contactInbox.contactId,
    inboxId: contactInbox.inboxId,
    channel: contactInbox.channel,
    source: contactInbox.source,
    sourceId: contactInbox.sourceId,
    sourceUserId: contactInbox.sourceUserId,
    sourceUsername: contactInbox.sourceUsername,
    followsBusiness: contactInbox.followsBusiness,
    followerCount: contactInbox.followerCount,
    language: contactInbox.language,
    lastMessageAt: contactInbox.lastMessageAt,
    lastIncomingMessageAt: contactInbox.lastIncomingMessageAt,
    contactLastReadAt: contactInbox.contactLastReadAt,
  }
}

const mapConversationContactInboxes = (
  contactInboxes: readonly (ContactInboxOperationalModel & {
    inbox: InboxModel
  })[],
  conversationSourceId: string | null,
  canViewEmailAndPhone: boolean,
): ConversationContactInboxResource[] =>
  contactInboxes.map((contactInbox) => ({
    ...mapConversationContactInbox(
      contactInbox,
      conversationSourceId,
      canViewEmailAndPhone,
    ),
    inbox: {
      name: contactInbox.inbox.name,
      status: inboxStatuses.safeParse(contactInbox.inbox.status).data ?? null,
    },
    adReferral: resolveAdReferral(contactInbox.referral),
    googleAdsClick: resolveGoogleAdsClick(contactInbox.referral),
    tiktokAdReferral: resolveTiktokAdReferral(contactInbox.referral),
    // Conversation routing (thread control): the composer's standby lock and
    // the owner pill read these off the listed conversation, so the allow-list
    // mapper must carry them or the lock never engages on reload.
    threadControlState: contactInbox.threadControlState,
    threadOwnerRole: contactInbox.threadOwnerRole,
    threadControlUpdatedAt: contactInbox.threadControlUpdatedAt,
    threadOwnerExpiresAt: contactInbox.threadOwnerExpiresAt,
    threadOwnerAppId: contactInbox.threadOwnerAppId,
    threadControlLastEvent: contactInbox.threadControlLastEvent,
  }))

const mapCompactConversationContactInboxes = (
  contactInboxes: readonly (ContactInboxOperationalModel & {
    inbox: InboxModel
  })[],
  conversationSourceId: string | null,
  canViewEmailAndPhone: boolean,
): ConversationCompactContactInboxResource[] =>
  contactInboxes.map((contactInbox) => ({
    ...mapConversationContactInbox(
      contactInbox,
      conversationSourceId,
      canViewEmailAndPhone,
    ),
    inbox: {
      id: contactInbox.inbox.id,
      name: contactInbox.inbox.name,
      channel: contactInbox.inbox.channel,
    },
  }))

/** Replaces the raw relation with the public `recentParticipants` shape. */
const withRecentParticipants = <
  T extends { conversationParticipants: ConversationParticipantPreview[] },
>({
  conversationParticipants,
  ...rest
}: T) => ({
  ...rest,
  recentParticipants: mapConversationParticipants(conversationParticipants),
})

type ConversationContactInbox = ContactInboxOperationalModel & {
  inbox: InboxModel
}

const NO_TAGS: ContactTagPreview = { tagCount: 0, tagPreview: [] }

/**
 * The tag preview of every contact on a page, in one batched read (a constant
 * two queries however many rows the page has).
 */
const loadTagPreviews = async (
  workspaceId: string,
  contacts: readonly ({ id: string } | null | undefined)[],
): Promise<Map<string, ContactTagPreview>> => {
  const contactIds = contacts.flatMap((contact) =>
    contact ? [contact.id] : [],
  )
  if (contactIds.length === 0) {
    return new Map()
  }
  return await tagService.listTagPreviewsByContactIds({
    workspaceId,
    contactIds,
    limit: ROW_TAG_PREVIEW_LIMIT,
  })
}

/**
 * Resolves a conversation's contact avatar. One contact often shows up in
 * several conversations of a page (a DM plus its comment threads); the avatar
 * for the same contact and contact inboxes is resolved once and shared, not
 * once per conversation.
 */
const createConversationContactResolver = (
  workspaceId: string,
  finalize: AvatarFinalizer,
  tagPreviews: ReadonlyMap<string, ContactTagPreview>,
  canViewEmailAndPhone: boolean,
) => {
  const avatars = new Map<string, Promise<string | null>>()
  return async <
    T extends {
      id: string
      avatar: string | null
      email: string | null
      phoneNumber: string | null
      displayName: string | null
    },
  >(
    contact: T | null,
    contactInboxes: readonly ConversationContactInbox[],
  ): Promise<(Omit<T, "displayName"> & ContactTagPreview) | null> => {
    if (!contact) {
      return null
    }
    const key = [contact.id, ...contactInboxes.map((ci) => ci.id)].join(":")
    let avatar = avatars.get(key)
    if (!avatar) {
      avatar = resolveContactAvatarUrl(
        { workspaceId, contact, contactInboxes },
        finalize,
      )
      avatars.set(key, avatar)
    }
    const { displayName, ...contactWithoutName } = contact
    const resolved = {
      ...contactWithoutName,
      // The stored full name itself never leaves the server: only whether
      // there is one, which the auto refresh uses to look a missing one up.
      hasStoredFullName: displayName != null,
      avatar: await avatar,
      ...(tagPreviews.get(contact.id) ?? NO_TAGS),
    }
    // Email and phone are masked here, at the server, for every payload this
    // resolver feeds: the UI no longer receives what it must not show.
    return canViewEmailAndPhone ? resolved : maskContactEmailAndPhone(resolved)
  }
}

type ListConversationsAccess = InboxListAccess & {
  view?: "compact" | "full"
  /** Return contact avatars as absolute URLs (public API) instead of storage
   * keys (builder UI); see `createAvatarFinalizer`. */
  publicUrls?: boolean
}

export function listConversations(
  data: ListConversationsRequest,
  access: ListConversationsAccess & { view: "compact" },
): Promise<ListConversationsCompactResponse>
export function listConversations(
  data: ListConversationsRequest,
  access: ListConversationsAccess & { view?: "full" },
): Promise<ListConversationsResponse>
export function listConversations(
  data: ListConversationsRequest,
  access: ListConversationsAccess,
): Promise<ListConversationsResponse | ListConversationsCompactResponse>
export async function listConversations(
  data: ListConversationsRequest,
  access: ListConversationsAccess,
): Promise<ListConversationsResponse | ListConversationsCompactResponse> {
  const { workspaceId, ...input } = data

  const limit = input.perPage ?? DEFAULT_PER_PAGE
  const order = input.order ?? "recentActivity"
  const cursor = input.cursor ? decodeInboxCursor(input.cursor, order) : null
  if (input.cursor && !cursor) {
    throw invalidCursorException()
  }

  // Inbox keyword search must not become an email/phone oracle for agents who
  // lack the emailAndPhone permission — the caller resolves visibility (from
  // the member's permissions for the private path, or `true` for workspace
  // tokens, which are workspace-level not member-scoped) and threads it through.
  const {
    rows: page,
    nextCursor: nextPosition,
    firstCursor,
  } = await listInboxPage({
    workspaceId,
    filters: input,
    cursor,
    access: {
      includeEmailAndPhone: access.includeEmailAndPhone,
      scopeWhere: access.scopeWhere,
    },
    limit,
    with: {
      contact: true,
      contactInboxes: {
        columns: contactInboxOperationalColumns,
        with: { inbox: true },
        // The first identity is the conversation's channel (`contactInboxes[0]`):
        // a later one (an SMS number attached by a flow) must not take its place.
        orderBy: { id: "asc" },
      },
      assignedUser: { columns: userColumnsWithoutSecrets },
      assignedInboxTeam: true,
      conversationParticipants: recentParticipantsRelation,
    },
  })

  // ── Shard-aware message lookups (parallelized) ──────────────────────────
  const messageRepository = await createMessageRepository()
  // The tag previews are one batched read, independent of the message lookups.
  const [lastMessagesByConversationId, tagPreviews, reviews] =
    await Promise.all([
      // One statement per message database and age bucket for the whole page
      // (the full-history lookups apart), not one per row.
      // Anchor on each conversation's own lastActivityAt, not a contactInbox's
      // lastMessageAt — a contact's ContactInbox is shared across their DM and
      // every comment-thread conversation, so its lastMessageAt reflects
      // whichever of those was most recently active, not this specific one.
      // Using the wrong (later) anchor excludes this conversation's real last
      // message from the sharded time window, returning an empty preview.
      // Don't bail when lastActivityAt is missing: historical imports populate
      // messages but never set it, so bailing hid the last-message preview.
      // resolveLastMessageSinceTime falls back to a full-history scan instead.
      messageRepository.findLastByConversations(
        page.map((c) => ({
          conversationId: c.id,
          sinceTime: resolveLastMessageSinceTime(c.lastActivityAt),
        })),
        { workspaceId },
      ),
      loadTagPreviews(
        workspaceId,
        page.map((c) => c.contact),
      ),
      // One statement for every review thread of the page.
      loadPageReviews(workspaceId, page),
    ])
  const resolveContact = createConversationContactResolver(
    workspaceId,
    createAvatarFinalizer(workspaceId, { publicUrls: access.publicUrls }),
    tagPreviews,
    access.includeEmailAndPhone,
  )

  // ── Build cursor pagination response ────────────────────────────────────
  const nextCursor = nextPosition ? encodeInboxCursor(nextPosition) : null

  const prevCursor = cursor
    ? encodeInboxCursor(firstCursor ?? { order, sortAt: new Date(), id: "0" })
    : null

  const pagination = {
    nextCursor,
    prevCursor,
  }
  // Both views share every field but the review and the contact inboxes.
  const sharedRow = async (c: (typeof page)[number]) => {
    const lastMessage = lastMessagesByConversationId.get(c.id)
    return {
      ...withRecentParticipants(c),
      kind: conversationKindOfSource(c.sourceId),
      contact: await resolveContact(c.contact ?? null, c.contactInboxes),
      assignedUser: c.assignedUser ?? null,
      assignedInboxTeam: c.assignedInboxTeam ?? null,
      messages: lastMessage ? [lastMessage] : [],
    }
  }
  if (access.view === "compact") {
    return {
      data: await Promise.all(
        page.map(async (c) => ({
          ...(await sharedRow(c)),
          review: compactReviewOf(c, reviews),
          contactInboxes: mapCompactConversationContactInboxes(
            c.contactInboxes,
            c.sourceId,
            access.includeEmailAndPhone,
          ),
        })),
      ),
      ...pagination,
    }
  }

  return {
    data: await Promise.all(
      page.map(async (c) => ({
        ...(await sharedRow(c)),
        review: fullReviewOf(c, reviews),
        contactInboxes: mapConversationContactInboxes(
          c.contactInboxes,
          c.sourceId,
          access.includeEmailAndPhone,
        ),
      })),
    ),
    ...pagination,
  }
}

// ── Find single conversation ──────────────────────────────────────────────────

export const findConversation = async (
  input: FindConversationRequest,
  options: { publicUrls?: boolean; includeEmailAndPhone: boolean },
): Promise<FindConversationResponse> => {
  const conversation = await conversationService.findWithFullRelations({
    where: input,
  })
  if (!conversation) {
    throw notFoundException("Conversation not found")
  }

  const messageRepository = await createMessageRepository()
  const [lastMessages, tagPreviews, reviews] = await Promise.all([
    messageRepository.findLastByConversation(conversation.id, {
      attachmentCountOnly: true,
      messageTypes: ["incoming", "outgoing"],
      limit: 1,
      // Anchor on this conversation's own lastActivityAt — see the comment in
      // listConversations() above for why contactInbox.lastMessageAt is wrong
      // here (shared across a contact's DM and every comment-thread conversation).
      // Falls back to a full-history scan when lastActivityAt is unset (historical
      // imports), so opening an imported conversation still shows its messages.
      sinceTime: resolveLastMessageSinceTime(
        conversation.lastActivityAt,
        endOfHour,
      ),
      workspaceId: input.workspaceId,
    }),
    loadTagPreviews(input.workspaceId, [conversation.contact]),
    loadPageReviews(input.workspaceId, [conversation]),
  ])

  return {
    data: {
      ...withRecentParticipants(conversation),
      kind: conversationKindOfSource(conversation.sourceId),
      review: fullReviewOf(conversation, reviews),
      contact: await createConversationContactResolver(
        input.workspaceId,
        createAvatarFinalizer(input.workspaceId, options),
        tagPreviews,
        options.includeEmailAndPhone,
      )(conversation.contact, conversation.contactInboxes),
      contactInboxes: mapConversationContactInboxes(
        conversation.contactInboxes,
        conversation.sourceId,
        options.includeEmailAndPhone,
      ),
      messages: lastMessages.length > 0 ? [lastMessages[0]] : [],
    },
  }
}
