import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
// Registers the audit recorder that workspace and channel writes dispatch to.
import "@chatbotx.io/business/audit"
import {
  contactActivityService,
  contactInboxService,
  contactReferralEventService,
  contactService,
  conversationService,
  inboxService,
  integrationApiService,
  messageService,
  reviewService,
  userService,
  webTouchService,
  workspaceApiTokenService,
  workspaceService,
} from "@chatbotx.io/business"
import { generateWorkspaceToken } from "@chatbotx.io/business/workspace-api-token/credentials"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import {
  channelPostRepository,
  contactInboxRepository,
  userRepository,
} from "@chatbotx.io/database/repositories"
import { createId } from "@chatbotx.io/utils"
import { reviewConversationSourceId } from "@chatbotx.io/utils/conversation"
import { hashPassword } from "better-auth/crypto"
import { type ApiResponse, callApi, pollUntil, sendInbound } from "./api"
import {
  findFixtureWorkspace,
  randomPassword,
  setUserPassword,
} from "./credentials"
import {
  AD_CONTACTS,
  assertCommunityEdition,
  CONTACT_ORDER,
  type ContactKey,
  contactEmail,
  contactName,
  E2E_USER,
  E2E_WORKSPACE_NAME,
  FIXTURE_STATE_FILE,
  type FixtureState,
  NO_EMAIL_CONTACTS,
  PHONE_CONTACT,
  PHONE_NUMBER,
  POSTS,
  type PostKey,
  PRIVATE_REPLY_CONTACT,
  PROVIDER_AI_THREADS,
  type ProviderAiKey,
  REVIEWS,
  type ReviewKey,
  SOURCES,
  TAGS,
} from "./environment"

/**
 * Creates (or brings back to its known state) everything the Playwright suite
 * reads, in the database the environment points at. Everything is namespaced
 * "E2E": a dedicated user, workspace, API channel, tags, one product and
 * order, two comment threads, and one direct conversation per ContactKey.
 * The builder and the worker must be running: inbound messages and replies go
 * through the public API and are processed by the worker.
 *
 *   dotenv -e ../../.env -- tsx e2e/fixtures/setup.ts
 */

const CHANNEL_NAME = "E2E API channel"
const PAGES_INBOX_NAME = "E2E Pages"
const PAGES_SOURCE_ID = "e2e-pages"
const PAGES_CHANNEL = "messenger"
const ROUTING_WHATSAPP_INBOX_NAME = "E2E Routing WhatsApp"
const ROUTING_WHATSAPP_SOURCE_ID = "e2e-routing-whatsapp"
const WORKSPACE_TOKEN_NAME = "e2e-fixtures"
const MAX_ROWS = 100

type ConversationRow = {
  id: string
  contactId: string
  contact: {
    email: string | null
    firstName: string | null
    lastName: string | null
  } | null
  contactInboxes: { inboxId: string; channel: string }[]
}

type ListResponse = { data: ConversationRow[] }

const log = (message: string): void => {
  process.stdout.write(`[e2e setup] ${message}\n`)
}

const expectOk = <Body>(
  response: ApiResponse<Body>,
  what: string,
  accepted: readonly number[] = [200, 201, 204],
): Body => {
  if (!accepted.includes(response.status)) {
    throw new Error(`${what} failed: HTTP ${response.status}`)
  }
  return response.body
}

/**
 * The fixture user, with `password` as its current credential.
 *
 * Documented exception to the service chain: no business service creates a
 * verified email/password user with a known password. Provisioning
 * (`findOrProvisionRootUser`, `provisionResellerAccount`) mails a generated
 * password over SMTP, and sign-up needs email verification. The repository's
 * `insertWithCredential` is the only path that writes one without mail.
 */
const ensureOwner = async (password: string): Promise<string> => {
  const existing = await userRepository.findIdByEmail({
    email: E2E_USER.email,
    tenantId: ROOT_TENANT_ID,
  })
  if (existing) {
    // A leftover user keeps whatever password teardown (or an earlier run) left.
    await setUserPassword(existing.id, password)
    return existing.id
  }
  const created = await userRepository.insertWithCredential({
    email: E2E_USER.email,
    name: E2E_USER.name,
    hashedPassword: await hashPassword(password),
    tenantId: ROOT_TENANT_ID,
  })
  // A provisioned account is forced through a password change on first sign-in.
  await userService.clearMustChangePassword(created.userId)
  // No quota row on purpose: on cloud the sign-up bootstrap row has zero
  // limits until the private quota worker publishes entitlements, which would
  // refuse the workspace; a user without a row is unlimited and never blocked
  // (`userQuotaService.hasCapacity`, `getAccessStateFromQuota`).
  log("created the E2E user")
  return created.userId
}

const ensureWorkspace = async (ownerId: string): Promise<string> => {
  const existing = await findFixtureWorkspace(ownerId)
  if (existing) {
    // The previous teardown scheduled it for deletion; setup brings it back.
    // `find` is served from the cache, which may predate that teardown, so the
    // check is not made on `existing`: cancelling reads the row under a lock
    // and changes nothing on a workspace that was never scheduled.
    await workspaceService.cancelDeletion({ id: existing.id })
    return existing.id
  }
  const workspace = await workspaceService.create({
    data: { name: E2E_WORKSPACE_NAME, ownerId, tenantId: ROOT_TENANT_ID },
    createdBy: ownerId,
    consumeInstallIntent: false,
  })
  log("created the E2E workspace")
  return workspace.id
}

/** A fresh workspace token for this run; older ones of the fixtures are removed (their plaintext is not recoverable). */
const issueWorkspaceToken = async (workspaceId: string): Promise<string> => {
  const tokens = await workspaceApiTokenService.listTokens({ workspaceId })
  for (const token of tokens) {
    if (token.name === WORKSPACE_TOKEN_NAME) {
      await workspaceApiTokenService.deleteToken({
        workspaceId,
        id: token.id,
      })
    }
  }
  const credentials = await generateWorkspaceToken()
  await workspaceApiTokenService.createToken({
    workspaceId,
    name: WORKSPACE_TOKEN_NAME,
    permission: "full",
    tokenHash: credentials.tokenHash,
    tokenPrefix: credentials.tokenPrefix,
    scopes: null,
  })
  return credentials.token
}

type Channel = { token: string; inboxId: string }

/** Reuses the API channel of the previous run while its token still works; otherwise creates one. */
const ensureChannel = async (
  ownerId: string,
  workspaceId: string,
  previous: FixtureState | null,
): Promise<Channel> => {
  if (previous?.workspaceId === workspaceId) {
    const me = await callApi(
      previous.channelToken,
      "GET",
      "/v1/channels/api/me",
    )
    if (me.status === 200) {
      return { token: previous.channelToken, inboxId: previous.channelInboxId }
    }
  }
  const created = await integrationApiService.createWithToken({
    ownerId,
    workspaceId,
    name: CHANNEL_NAME,
  })
  log("created the E2E API channel")
  return { token: created.token, inboxId: created.inboxId }
}

/** Leftover API channels of failed runs would add inboxes to every list the specs read; only the current one stays connected. */
const disconnectOtherChannels = async (
  ownerId: string,
  workspaceId: string,
  keepInboxId: string,
): Promise<void> => {
  const inboxes =
    await inboxService.listWithIntegrationsByWorkspace(workspaceId)
  for (const inbox of inboxes) {
    if (
      inbox.channel === "api" &&
      inbox.name === CHANNEL_NAME &&
      inbox.id !== keepInboxId &&
      inbox.status !== "disconnected"
    ) {
      await integrationApiService.disconnect({
        id: inbox.id,
        inboxId: inbox.id,
        workspaceId,
        ownerId,
      })
      log(`disconnected a leftover API channel (${inbox.id})`)
    }
  }
}

const listE2eConversations = async (
  token: string,
  extra = "",
): Promise<ConversationRow[]> => {
  const response = await callApi<ListResponse>(
    token,
    "GET",
    `/v1/conversations?perPage=${MAX_ROWS}${extra}`,
  )
  return expectOk(response, "listing conversations").data
}

/**
 * A contact belongs to one inbox, so after a teardown and a setup (a new API
 * channel) the old channel's contacts would stay beside the new ones: the realtime
 * spec writes as "E2E Live" on the new channel and the list then holds a second
 * row for the same person, and each cycle adds another. The list renders its
 * rows in a virtualised window, so these extra rows push the oldest fixture
 * contacts out of it. The contacts of any API channel but the current one are
 * therefore deleted (public API, as a client would) and the direct
 * conversations are ingested again on the current channel below. Returns how
 * many were removed.
 */
const removeContactsOfOtherChannels = async (
  token: string,
  currentInboxId: string,
): Promise<number> => {
  const rows = await listE2eConversations(token, "&resolution=all")
  const staleContactIds = new Set(
    rows
      .filter(
        (row) =>
          row.contactInboxes.length > 0 &&
          row.contactInboxes.every(
            (contactInbox) =>
              contactInbox.channel === "api" &&
              contactInbox.inboxId !== currentInboxId,
          ),
      )
      .map((row) => row.contactId),
  )
  for (const contactId of staleContactIds) {
    expectOk(
      await callApi(token, "DELETE", `/v1/contacts/id:${contactId}`),
      "deleting a contact of an earlier API channel",
    )
    log(`deleted a contact of an earlier API channel (${contactId})`)
  }
  return staleContactIds.size
}

const findConversation = (
  rows: readonly ConversationRow[],
  key: ContactKey,
): ConversationRow | undefined =>
  rows.find(
    (row) =>
      row.contact?.firstName === "E2E" &&
      row.contact.lastName === contactName(key).replace("E2E ", ""),
  )

/** A run killed while a spec had a conversation completed leaves it archived; the lists below read the open ones only, so every completed conversation of the fixture workspace is reopened first. */
const reopenCompletedConversations = async (token: string): Promise<void> => {
  const closed = await listE2eConversations(token, "&resolution=closed")
  for (const { id } of closed) {
    expectOk(
      await callApi(token, "POST", `/v1/conversations/${id}/unarchive`),
      "reopening a completed conversation",
    )
    log(`reopened a completed conversation (${id})`)
  }
}

/** Sends the first message of each contact that has no conversation yet, one at a time, so the order of their first messages is fixed. */
const ensureDirectConversations = async (
  workspaceToken: string,
  channelToken: string,
): Promise<Map<ContactKey, ConversationRow>> => {
  for (const key of CONTACT_ORDER) {
    if (findConversation(await listE2eConversations(workspaceToken), key)) {
      continue
    }
    await sendInbound(channelToken, {
      contact: {
        sourceId: `e2e-inbox-${key}`,
        firstName: "E2E",
        lastName: contactName(key).replace("E2E ", ""),
        email: contactEmail(key),
      },
      message: {
        sourceId: `e2e-inbox-${key}-1`,
        text: `E2E hello ${key}`,
      },
    })
    await pollUntil(
      () => listE2eConversations(workspaceToken),
      (rows) => findConversation(rows, key) !== undefined,
      `the conversation of ${key}`,
    )
    log(`ingested ${key}`)
  }
  const rows = await listE2eConversations(workspaceToken)
  const byKey = new Map<ContactKey, ConversationRow>()
  for (const key of CONTACT_ORDER) {
    const row = findConversation(rows, key)
    if (!row) {
      throw new Error(`No conversation for ${key}`)
    }
    byKey.set(key, row)
  }
  return byKey
}

const ensureTag = async (token: string, name: string): Promise<string> => {
  const found = await callApi<{ id: string }>(
    token,
    "GET",
    `/v1/tags/${encodeURIComponent(name)}`,
  )
  if (found.status === 200) {
    return found.body.id
  }
  return expectOk(
    await callApi<{ id: string }>(token, "POST", "/v1/tags", { name }),
    `creating tag ${name}`,
  ).id
}

const TAGGING: Record<ContactKey, readonly (keyof typeof TAGS)[]> = {
  hana: [],
  eve: [],
  ada: ["alpha", "beta"],
  cleo: [],
  ben: ["alpha"],
  dan: ["beta"],
  live: [],
  ivy: [],
  zed: [],
}

const ensureTags = async (
  token: string,
  rows: ReadonlyMap<ContactKey, ConversationRow>,
): Promise<void> => {
  const tagIds = {
    alpha: await ensureTag(token, TAGS.alpha),
    beta: await ensureTag(token, TAGS.beta),
  }
  for (const [key, row] of rows) {
    const wanted = TAGGING[key].map((tag) => tagIds[tag])
    if (wanted.length > 0) {
      expectOk(
        await callApi(token, "POST", `/v1/contacts/id:${row.contactId}/tags`, {
          tagIds: wanted,
        }),
        `tagging ${key}`,
      )
    }
  }
}

/**
 * Writes the contact info the "Has phone" and "Has email" filters read, on the
 * contact itself (the filters read `Contact.phoneNumber` and `Contact.email`):
 * the phone contact gets its phone number, and the no-email contacts lose the
 * email they were ingested with (`null` and the empty string). The service
 * call is the documented exception: no public API writes an empty email, and a
 * provider-sync write fires no "info provided" trigger. Idempotent: it writes
 * the same values every run.
 */
const ensureContactInfo = async (
  workspaceId: string,
  rows: ReadonlyMap<ContactKey, ConversationRow>,
): Promise<void> => {
  const phoneRow = rows.get(PHONE_CONTACT)
  if (!phoneRow) {
    throw new Error(`No conversation for ${PHONE_CONTACT}`)
  }
  await contactService.updateWithInfo(
    { workspaceId, id: phoneRow.contactId },
    { phoneNumber: PHONE_NUMBER },
    "providerSynced",
  )
  for (const [key, email] of Object.entries(NO_EMAIL_CONTACTS)) {
    const row = rows.get(key as ContactKey)
    if (!row) {
      throw new Error(`No conversation for ${key}`)
    }
    await contactService.updateWithInfo(
      { workspaceId, id: row.contactId },
      { email },
      "erased",
    )
  }
}

/**
 * Cleo is paused by a member (public API, reason `manual`: "Bot turned off")
 * and ada by a flow ("Transferred to human"). The public API only pauses as a
 * member, so the handover goes through the service a flow step calls: the
 * documented exception for this reason (a real flow needs a bot and a trigger).
 * Only a conversation whose bot is on is paused, so a second run changes nothing.
 */
const ensureBotStates = async (
  token: string,
  workspaceId: string,
  rows: ReadonlyMap<ContactKey, ConversationRow>,
): Promise<void> => {
  const cleo = rows.get("cleo")
  const ada = rows.get("ada")
  if (!(cleo && ada)) {
    throw new Error("No conversation for cleo or ada")
  }
  const handling = new Set(
    (await listE2eConversations(token, "&aiState=handling")).map(
      (item) => item.id,
    ),
  )
  if (handling.has(cleo.id)) {
    expectOk(
      await callApi(token, "POST", `/v1/conversations/${cleo.id}/disable-bot`),
      "pausing cleo",
    )
  }
  if (handling.has(ada.id)) {
    await conversationService.handOffIfBotEnabled({
      workspaceId,
      conversationId: ada.id,
      botPauseReason: "flow",
    })
  }
}

const SHOULD_BE_REPLIED: readonly ContactKey[] = ["ben", "live"]

/** Sends the member reply of the contacts that must be answered, once; a reply cannot be taken back. */
const ensureReplies = async (
  token: string,
  rows: ReadonlyMap<ContactKey, ConversationRow>,
): Promise<void> => {
  const unreplied = new Set(
    (await listE2eConversations(token, "&replyState=unreplied")).map(
      (row) => row.id,
    ),
  )
  for (const key of SHOULD_BE_REPLIED) {
    const row = rows.get(key)
    if (!(row && unreplied.has(row.id))) {
      continue
    }
    expectOk(
      await callApi(
        token,
        "POST",
        `/v1/contacts/id:${row.contactId}/messages`,
        {
          text: `E2E reply to ${key}`,
        },
      ),
      `replying to ${key}`,
    )
    await pollUntil(
      () => listE2eConversations(token, "&replyState=unreplied"),
      (list) => !list.some((item) => item.id === row.id),
      `the reply to ${key}`,
    )
    log(`replied to ${key}`)
  }
}

const READ: readonly ContactKey[] = ["cleo", "ben", "live"]
const ASSIGNED_TO_OWNER: readonly ContactKey[] = ["ada", "ben"]

/** Read, unread and assignee are written last: a reply or an inbound message changes them. */
const applyConversationState = async (
  token: string,
  ownerId: string,
  rows: ReadonlyMap<ContactKey, ConversationRow>,
): Promise<void> => {
  for (const [key, row] of rows) {
    const action = READ.includes(key) ? "read" : "unread"
    expectOk(
      await callApi(token, "POST", `/v1/conversations/${row.id}/${action}`),
      `${action} ${key}`,
    )
    if (ASSIGNED_TO_OWNER.includes(key)) {
      expectOk(
        await callApi(token, "POST", `/v1/conversations/${row.id}/assign`, {
          assignedId: `u_${ownerId}`,
        }),
        `assigning ${key}`,
      )
    }
  }
}

/** One product and one pending order for dan, so the "Orders" filters have something to match. */
const ensureOrder = async (
  token: string,
  dan: ConversationRow,
  previous: FixtureState | null,
  workspaceId: string,
): Promise<{ productId: string; orderId: string }> => {
  if (previous?.workspaceId === workspaceId && previous.orderId) {
    return { productId: previous.productId, orderId: previous.orderId }
  }
  const product = expectOk(
    await callApi<{ id: string }>(token, "POST", "/v1/products", {
      name: "E2E product",
      price: 10,
    }),
    "creating the product",
  )
  const order = expectOk(
    await callApi<{ id: string }>(token, "POST", "/v1/orders", {
      contact: `id:${dan.contactId}`,
      items: [{ productId: product.id, quantity: 1 }],
    }),
    "creating the order",
  )
  log("created the product and the order")
  return { productId: product.id, orderId: order.id }
}

/**
 * What the provider and the members record on a comment thread, put back to
 * the known state every run: the post's live state (comment ingestion), the
 * order mark (the public API) and the private reply (the worker, before it
 * calls the provider). Fay's post was live, her thread is marked as an order
 * and was privately answered; gus's post was not live and his thread is not
 * marked.
 */
const ensureCommentMarkers = async (
  token: string,
  workspaceId: string,
  conversationId: string,
  postKey: PostKey,
): Promise<void> => {
  const isFay = postKey === "one"
  await conversationService.updateFlowStepState({
    workspaceId,
    conversationId,
    sourcePostLiveState: isFay ? "live" : "notLive",
  })
  expectOk(
    await callApi(
      token,
      "POST",
      `/v1/conversations/${conversationId}/${isFay ? "mark-order" : "unmark-order"}`,
    ),
    `the order mark of ${postKey}`,
  )
  if (isFay) {
    await conversationService.tryMarkPrivateReply({
      workspaceId,
      conversationId,
      attemptAt: new Date(),
    })
  }
}

/** The "E2E Pages" Messenger inbox (no integration row, so no job could reach Meta). */
const ensurePagesInbox = async (ownerId: string, workspaceId: string) =>
  (
    await inboxService.create({
      data: {
        workspaceId,
        name: PAGES_INBOX_NAME,
        channel: PAGES_CHANNEL,
        sourceId: PAGES_SOURCE_ID,
      },
      ownerId,
      skipQuota: true,
    })
  ).inbox

/**
 * Comment threads. The public API cannot create them (the provider does), so
 * they are written through the services: a post row, a contact on a Messenger
 * inbox, and the conversation keyed by the post's external id.
 */
const ensureCommentThreads = async (
  token: string,
  ownerId: string,
  workspaceId: string,
): Promise<Record<PostKey, string>> => {
  const inbox = await ensurePagesInbox(ownerId, workspaceId)
  const existing = await listE2eConversations(token, "&kind=comment")
  const posts = Object.entries(POSTS) as [PostKey, (typeof POSTS)[PostKey]][]
  const postIds: Partial<Record<PostKey, string>> = {}
  for (const [postKey, post] of posts) {
    const externalPostId = `e2e-post-${postKey}`
    // Documented exception to the service chain: a post row is written by the
    // provider sync (`channelPostSyncService.commitPage`, which needs a claimed
    // sync of a connected channel) or lazily when a comment webhook counts it;
    // no business service inserts one with a caption.
    const postId = await channelPostRepository.upsertPublished({
      channel: PAGES_CHANNEL,
      externalPostId,
      inboxId: inbox.id,
      integrationId: createId(),
      known: {
        caption: post.caption,
        contentType: null,
        permalink: null,
        publishedAt: new Date(),
        thumbnail: null,
      },
      sourceAccountId: PAGES_SOURCE_ID,
      workspaceId,
    })
    if (!postId) {
      throw new Error(`No post row for ${post.caption}`)
    }
    postIds[postKey] = postId
    const email = `e2e-inbox-${postKey}-commenter@chatbotx-e2e.example.test`
    const thread = existing.find((row) => row.contact?.email === email)
    if (thread) {
      await ensureCommentMarkers(token, workspaceId, thread.id, postKey)
      continue
    }
    const { contact } = await contactService.createWithInbox({
      workspaceId,
      input: {
        email,
        firstName: "E2E",
        lastName: post.commenter.replace("E2E ", ""),
        gender: "unknown",
        channel: PAGES_CHANNEL,
        inboxId: inbox.id,
        contactId: `e2e-commenter-${postKey}`,
      },
    })
    const conversation = await conversationService.findOrCreate({
      workspaceId,
      contactId: contact.id,
      sourceId: externalPostId,
    })
    await ensureCommentMarkers(token, workspaceId, conversation.id, postKey)
    expectOk(
      await callApi(
        token,
        "POST",
        `/v1/conversations/${conversation.id}/unread`,
      ),
      `unread ${post.commenter}`,
    )
    log(`created the comment thread under ${post.caption}`)
  }
  if (!(postIds.one && postIds.two)) {
    throw new Error("A post row is missing")
  }
  return { one: postIds.one, two: postIds.two }
}

const HOUR_MS = 60 * 60 * 1000

type RoutingWrite = Omit<
  Parameters<typeof contactInboxRepository.applyThreadControlTransition>[0],
  "id" | "workspaceId"
>

/** What the routing webhooks leave on the contact inbox of each provider AI thread. */
const PROVIDER_AI_ROUTING: Record<
  (typeof PROVIDER_AI_THREADS)[ProviderAiKey],
  (now: Date) => RoutingWrite
> = {
  handling: (now) => ({
    event: "standbyReceived",
    ownerRole: "ai_agent",
    ownerRoleProvenance: { source: "metaEvent", observedAt: now },
    occurredAt: now,
  }),
  turnedOff: (now) => ({
    event: "taken",
    ownerRole: "escalation",
    aiExit: { reason: "turnedOff" },
    occurredAt: now,
  }),
  handedOver: (now) => ({
    event: "controlPassed",
    ownerRole: null,
    aiExit: { reason: "handedOver" },
    occurredAt: now,
  }),
  inferred: (now) => ({
    event: "standbyReceived",
    ownerRole: "ai_agent",
    ownerRoleProvenance: { source: "inferredLiveEveryone", observedAt: now },
    occurredAt: now,
  }),
  expired: (now) => {
    const longAgo = new Date(now.getTime() - 30 * HOUR_MS)
    return {
      event: "standbyReceived",
      ownerRole: "ai_agent",
      ownerRoleProvenance: { source: "metaEvent", observedAt: longAgo },
      occurredAt: longAgo,
    }
  },
}

/**
 * The direct conversations of the Messages menu's AI options (see
 * `PROVIDER_AI_THREADS`): "AI turned off" on a WhatsApp inbox (the channel whose
 * agent-off take-back records it, written the way that take-back writes it: a
 * `taken` by the escalation role), the others on the Messenger Pages inbox. Documented exception to the service chain: the routing
 * state is written by the provider's routing webhooks, which cannot be run here,
 * so it goes through the guarded writer those webhooks use. Written before the
 * direct conversations so these rows stay the OLDEST of the workspace (like the
 * review threads) and never push a fixture row out of the virtualised list.
 */
const ensureProviderAiThreads = async (input: {
  token: string
  ownerId: string
  workspaceId: string
  messengerInboxId: string
}): Promise<void> => {
  const { token, ownerId, workspaceId, messengerInboxId } = input
  // An earlier run seeded "AI turned off" on the Messenger inbox, which the
  // product can never produce: delete that contact so the WhatsApp one is the
  // only match (a contact belongs to one inbox, so it cannot be migrated).
  const legacy = await contactInboxService.findBy({
    where: { inboxId: messengerInboxId, sourceId: "e2e-provider-ai-aiOff" },
  })
  if (legacy) {
    expectOk(
      await callApi(token, "DELETE", `/v1/contacts/id:${legacy.contactId}`),
      "deleting the Messenger AI turned off fixture of an earlier run",
    )
    log("deleted the Messenger AI turned off fixture of an earlier run")
  }
  const inboxes: Record<"messenger" | "whatsapp", string> = {
    messenger: messengerInboxId,
    whatsapp: (
      await inboxService.create({
        data: {
          workspaceId,
          name: ROUTING_WHATSAPP_INBOX_NAME,
          channel: "whatsapp",
          sourceId: ROUTING_WHATSAPP_SOURCE_ID,
        },
        ownerId,
        skipQuota: true,
      })
    ).inbox.id,
  }
  const now = new Date()
  for (const [key, routing] of Object.entries(PROVIDER_AI_THREADS) as [
    ProviderAiKey,
    (typeof PROVIDER_AI_THREADS)[ProviderAiKey],
  ][]) {
    // Messenger never records the agent-off reason, so "AI turned off" lives on WhatsApp.
    const channel = routing === "turnedOff" ? "whatsapp" : "messenger"
    const { contactId, contactInboxId } = await ensureReviewContact(
      workspaceId,
      inboxes[channel],
      `e2e-provider-ai-${key}`,
      contactName(key),
      channel,
    )
    await conversationService.findOrCreate({
      workspaceId,
      contactId,
      sourceId: null,
    })
    await contactInboxRepository.applyThreadControlTransition({
      id: contactInboxId,
      workspaceId,
      ...PROVIDER_AI_ROUTING[routing](now),
    })
  }
}

/** `providerCreatedAt` of the review rows: only shown, never a lookup key. */
const REVIEW_WRITTEN_AT = new Date("2026-10-01T09:00:00.000Z")

const reviewKeyOf = (key: ReviewKey): string => `e2e-page_e2e-review-${key}`

type ReviewContact = { contactId: string; contactInboxId: string }

/** A reviewer or commenter: a Messenger contact whose contact-inbox source id is `externalId` (so `isReviewerThread` holds for the reviewer). */
const ensureReviewContact = async (
  workspaceId: string,
  inboxId: string,
  externalId: string,
  name: string,
  channel: "messenger" | "whatsapp" = PAGES_CHANNEL,
): Promise<ReviewContact> => {
  const find = () =>
    contactInboxService.findBy({ where: { inboxId, sourceId: externalId } })
  let contactInbox = await find()
  if (!contactInbox) {
    await contactService.createWithInbox({
      workspaceId,
      input: {
        email: `${externalId}@chatbotx-e2e.example.test`,
        firstName: "E2E",
        lastName: name.replace("E2E ", ""),
        gender: "unknown",
        channel,
        inboxId,
        contactId: externalId,
        // A WhatsApp contact keyed by its BSUID alone, so no phone number is needed.
        ...(channel === "whatsapp" && { sourceUserId: externalId }),
      },
    })
    contactInbox = await find()
  }
  if (!contactInbox) {
    throw new Error(`No contact inbox for ${externalId}`)
  }
  return { contactId: contactInbox.contactId, contactInboxId: contactInbox.id }
}

/**
 * One incoming comment of a review thread, written the way the pipeline's
 * `saveAndBroadcastMessage` would leave it: the message through the service
 * and the conversation's inbound activity, general tracking only (no comment
 * pointer, no post fields). `at` is the review row's `createdAt` plus a few
 * milliseconds (a message is saved after its review row, as in production), so
 * the row's reply lookup (`getSafeSinceTime(review.createdAt)`) finds it, and it
 * is the same on every run: the message dedup lookup starts about a day before
 * `at`. It is also older than every other fixture conversation, which are
 * written after this step, and never in the future.
 */
const ensureReviewMessage = async (input: {
  workspaceId: string
  conversationId: string
  contact: ReviewContact
  sourceId: string
  text: string
  at: Date
}) => {
  const { message } = await messageService.createOrUpdate({
    workspaceId: input.workspaceId,
    conversationId: input.conversationId,
    contactInboxId: input.contact.contactInboxId,
    messageType: "incoming",
    senderType: "contact",
    senderId: input.contact.contactId,
    contentType: "text",
    type: "comment",
    sourceId: input.sourceId,
    text: input.text,
    createdAt: input.at,
  })
  await conversationService.recordInboundActivity({
    workspaceId: input.workspaceId,
    conversationId: input.conversationId,
    contactInboxId: input.contact.contactInboxId,
    contactId: input.contact.contactId,
    tracking: {},
    at: message.createdAt,
    contactRepliedAt: message.createdAt,
  })
  return message
}

/**
 * A reply of the page to a message of a review thread, as a sent one is
 * stored: an outgoing comment under its parent, and the human-reply claim of
 * `markAgentReplied` (what `createOutgoing` records, which sets
 * `adminRepliedAt`). Nothing is enqueued, so nothing is delivered.
 */
const ensureReviewReply = async (input: {
  workspaceId: string
  conversationId: string
  contact: ReviewContact
  parent: { id: string; sourceId: string | null }
  at: Date
}) => {
  const { message } = await messageService.createOrUpdate({
    workspaceId: input.workspaceId,
    conversationId: input.conversationId,
    contactInboxId: input.contact.contactInboxId,
    messageType: "outgoing",
    senderType: "api",
    contentType: "text",
    type: "comment",
    parentId: input.parent.id,
    sourceId: `${input.parent.sourceId}_reply`,
    text: "E2E reply",
    createdAt: input.at,
  })
  await conversationService.markAgentReplied({
    id: input.conversationId,
    workspaceId: input.workspaceId,
    at: message.createdAt,
  })
  return message
}

type ReviewThreadRow = {
  key: ReviewKey
  conversationId: string
  unreplied: boolean
  unread: boolean
}

/**
 * Review threads (`REVIEWS`), on the "E2E Pages" Messenger inbox. Written
 * through the business services, like the comment threads: a `Review` row,
 * the reviewer's and the commenters' contacts, one `review:<id>` conversation
 * per person, the review message and comments as incoming comments, and for
 * a review that is not `unreplied` the page's reply. A removed review's
 * messages are soft-deleted as the removal does. Nothing is enqueued, no worker
 * handler runs, the ingestion switch is not read and nothing calls Meta. A
 * rerun finds every row again. All times sit within a few milliseconds of the
 * review rows' own `createdAt` (the setup time of the first run), so the review
 * threads are the oldest rows of the workspace on the first run and on every
 * rerun, and nothing is dated in the future; only one thread is left unread. Ends by reading the unread and unreplied
 * review lists back, so a fixture that does not produce them fails setup.
 */
const ensureReviewThreads = async (
  token: string,
  workspaceId: string,
  inboxId: string,
): Promise<void> => {
  const written: ReviewThreadRow[] = []
  for (const [key, spec] of Object.entries(REVIEWS) as [
    ReviewKey,
    (typeof REVIEWS)[ReviewKey],
  ][]) {
    const identity = {
      workspaceId,
      inboxId,
      providerReviewKey: reviewKeyOf(key),
      provider: "facebook" as const,
    }
    const reviewerExternalId = `e2e-reviewer-${key}`
    const review =
      key === "commentOnly"
        ? await reviewService.ensureForComment(identity)
        : await reviewService.upsertFromEvent({
            ...identity,
            action: key === "detailsOnly" ? "edit" : "add",
            fields: {
              reviewerExternalId,
              reviewerName: spec.reviewerName,
              text: spec.text,
              ...(spec.recommendation && {
                recommendation: spec.recommendation,
              }),
              rating: 5,
              ...(key !== "detailsOnly" && {
                providerCreatedAt: REVIEW_WRITTEN_AT,
              }),
            },
          })
    // A removed review is never changed again: a rerun reads it back.
    const row = review ?? (await reviewService.findByKey(identity))
    if (!row) {
      throw new Error(`No review row for ${key}`)
    }
    const sourceId = reviewConversationSourceId(row.id)
    const threads: {
      externalId: string
      name: string
      sourceId: string
      text: string
      isReviewer: boolean
    }[] = [
      ...(key === "commentOnly" || key === "detailsOnly"
        ? []
        : [
            {
              externalId: reviewerExternalId,
              name: spec.reviewerName,
              sourceId: reviewKeyOf(key),
              text: spec.text || "E2E review",
              isReviewer: true,
            },
          ]),
      ...spec.commenters.map((name, index) => ({
        externalId: `e2e-review-commenter-${key}-${index}`,
        name,
        sourceId: `${reviewKeyOf(key)}_c${index}`,
        text: `E2E comment ${index + 1} under the ${key} review`,
        isReviewer: false,
      })),
    ]
    const removed: { id: string; createdAt: Date; sourceId: string | null }[] =
      []
    for (const [index, thread] of threads.entries()) {
      const contact = await ensureReviewContact(
        workspaceId,
        inboxId,
        thread.externalId,
        thread.name,
      )
      const conversation = await conversationService.findOrCreate({
        workspaceId,
        contactId: contact.contactId,
        sourceId,
      })
      const message = await ensureReviewMessage({
        workspaceId,
        conversationId: conversation.id,
        contact,
        sourceId: thread.sourceId,
        text: thread.text,
        at: new Date(row.createdAt.getTime() + index + 1),
      })
      removed.push(message)
      if (!spec.unreplied) {
        removed.push(
          await ensureReviewReply({
            workspaceId,
            conversationId: conversation.id,
            contact,
            parent: message,
            at: new Date(message.createdAt.getTime() + 1),
          }),
        )
      }
      // Read, except the one thread a check needs unread: the review threads
      // are the oldest rows of the workspace, and an unread one is the only
      // way into the Unread list.
      const keepUnread = key === "positive" && thread.isReviewer
      expectOk(
        await callApi(
          token,
          "POST",
          `/v1/conversations/${conversation.id}/${keepUnread ? "unread" : "read"}`,
        ),
        `${keepUnread ? "unread" : "read"} ${thread.name}`,
      )
      written.push({
        key,
        conversationId: conversation.id,
        unreplied: spec.unreplied,
        unread: keepUnread,
      })
    }
    if (key === "deleted") {
      await reviewService.markDeleted(identity)
      // The removal deletes the review message and the replies under it.
      for (const message of removed) {
        await messageService.delete({
          id: message.id,
          createdAt: message.createdAt,
          sourceId: message.sourceId ?? undefined,
          workspaceId,
        })
      }
    }
    log(`ensured the ${key} review (${threads.length} thread(s))`)
  }
  await assertReviewThreadsListed(token, written)
}

/** The unread and unreplied review lists hold exactly the rows the fixture made them: a mismatch is a broken fixture, not a flaky spec. */
const assertReviewThreadsListed = async (
  token: string,
  written: readonly ReviewThreadRow[],
): Promise<void> => {
  const ids = async (extra: string): Promise<Set<string>> =>
    new Set(
      (
        await listE2eConversations(token, `&kind=review&resolution=all${extra}`)
      ).map((row) => row.id),
    )
  const unread = await ids(`&tags=${encodeURIComponent('["unread"]')}`)
  const unreplied = await ids("&replyState=unreplied")
  if (!written.some((thread) => thread.unread)) {
    throw new Error("The review fixture has no unread thread")
  }
  const expectedUnreplied = written
    .filter((thread) => thread.unreplied)
    .map((thread) => thread.conversationId)
  if (expectedUnreplied.length === 0) {
    throw new Error("The review fixture has no unreplied thread")
  }
  const wrong = [
    ...written
      .filter((thread) => thread.unread !== unread.has(thread.conversationId))
      .map(
        (thread) =>
          `${thread.key} is ${thread.unread ? "not " : ""}unread in the list`,
      ),
    ...written
      .filter(
        (thread) => thread.unreplied !== unreplied.has(thread.conversationId),
      )
      .map(
        (thread) =>
          `${thread.key} is ${thread.unreplied ? "not " : ""}unreplied in the list`,
      ),
  ]
  if (wrong.length > 0) {
    throw new Error(`The review fixture is off: ${wrong.join("; ")}`)
  }
}

/**
 * Where the direct contacts came from (`SOURCES`): the two ads, the pages and
 * the campaign parameter, and a private reply from post one. A provider
 * cannot be run here and the API channel carries neither an ad nor a page, so
 * these go through the services the worker's writers call (ad touch, web
 * touch, private reply source). Every write is idempotent (a fixed event key
 * for the ads, an upsert for the activity), so a second run changes nothing.
 */
const ensureSourceActivity = async (
  workspaceId: string,
  rows: ReadonlyMap<ContactKey, ConversationRow>,
  postIds: Record<PostKey, string>,
): Promise<void> => {
  const contactIdOf = (key: ContactKey): string => {
    const row = rows.get(key)
    if (!row) {
      throw new Error(`No conversation for ${key}`)
    }
    return row.contactId
  }
  const occurredAt = new Date()

  for (const [adKey, contactKey] of Object.entries(AD_CONTACTS)) {
    const ad = SOURCES.ads[adKey as keyof typeof SOURCES.ads]
    const contactId = contactIdOf(contactKey)
    const [contactInbox] = await contactInboxService.listByContactId({
      workspaceId,
      contactId,
    })
    if (!contactInbox) {
      throw new Error(`No contact inbox for ${contactKey}`)
    }
    await contactReferralEventService.recordAdTouches({
      workspaceId,
      contactId,
      contactInboxId: contactInbox.id,
      channel: contactInbox.channel,
      referral: { adId: ad.id, adTitle: ad.title, source: "ADS" },
      occurrence: {
        occurredAt: new Date(ad.occurredAt),
        eventKey: `e2e-ad-${adKey}`,
      },
    })
  }

  for (const [contactKey, urls] of Object.entries(SOURCES.visitedUrls)) {
    for (const url of urls) {
      const references = await webTouchService.resolve({ url, workspaceId })
      await contactActivityService.record({
        workspaceId,
        entries: references.map(({ referenceId, referenceType }) => ({
          activityType: "webPageVisited",
          contactId: contactIdOf(contactKey as ContactKey),
          occurredAt,
          referenceId,
          referenceType,
        })),
      })
    }
  }

  await contactActivityService.recordPrivateReplySource({
    channelPostId: postIds.one,
    contactId: contactIdOf(PRIVATE_REPLY_CONTACT),
    occurredAt,
    workspaceId,
  })
  log("recorded the ads, pages and private reply sources")
}

const readPreviousState = (): FixtureState | null => {
  try {
    return JSON.parse(readFileSync(FIXTURE_STATE_FILE, "utf8")) as FixtureState
  } catch {
    return null
  }
}

const writeState = (state: FixtureState): void => {
  mkdirSync(path.dirname(FIXTURE_STATE_FILE), { recursive: true })
  writeFileSync(FIXTURE_STATE_FILE, JSON.stringify(state, null, 2))
}

const main = async (): Promise<void> => {
  assertCommunityEdition()
  const previous = readPreviousState()
  const userPassword = randomPassword()
  const ownerId = await ensureOwner(userPassword)
  const workspaceId = await ensureWorkspace(ownerId)
  const workspaceToken = await issueWorkspaceToken(workspaceId)
  const channel = await ensureChannel(ownerId, workspaceId, previous)
  await disconnectOtherChannels(ownerId, workspaceId, channel.inboxId)

  // Written before the slow steps so a failed run still leaves the ids teardown needs.
  const baseState: FixtureState = {
    userPassword,
    workspaceId,
    ownerUserId: ownerId,
    channelToken: channel.token,
    workspaceToken,
    channelInboxId: channel.inboxId,
    productId: previous?.productId ?? "",
    orderId: previous?.orderId ?? "",
  }
  writeState(baseState)

  await reopenCompletedConversations(workspaceToken)
  const removedContacts = await removeContactsOfOtherChannels(
    workspaceToken,
    channel.inboxId,
  )
  // Dan's order goes with the contact that was deleted: forget it at once, so
  // a run that fails further down does not leave an order id that is no
  // longer dan's for the next run to trust.
  const orderState = removedContacts > 0 ? null : previous
  if (removedContacts > 0) {
    writeState({ ...baseState, productId: "", orderId: "" })
  }
  // Before every other conversation: the review threads must stay the OLDEST
  // rows of the workspace (see `ensureReviewThreads`), so the specs that look
  // for fixture rows in the virtualised list never meet them.
  const pagesInbox = await ensurePagesInbox(ownerId, workspaceId)
  await ensureReviewThreads(workspaceToken, workspaceId, pagesInbox.id)
  await ensureProviderAiThreads({
    token: workspaceToken,
    ownerId,
    workspaceId,
    messengerInboxId: pagesInbox.id,
  })
  const rows = await ensureDirectConversations(workspaceToken, channel.token)
  await ensureTags(workspaceToken, rows)
  await ensureReplies(workspaceToken, rows)
  await ensureContactInfo(workspaceId, rows)
  await ensureBotStates(workspaceToken, workspaceId, rows)
  const dan = rows.get("dan")
  if (!dan) {
    throw new Error("No conversation for dan")
  }
  const order = await ensureOrder(workspaceToken, dan, orderState, workspaceId)
  const postIds = await ensureCommentThreads(
    workspaceToken,
    ownerId,
    workspaceId,
  )
  await ensureSourceActivity(workspaceId, rows, postIds)
  await applyConversationState(workspaceToken, ownerId, rows)

  writeState({
    ...baseState,
    productId: order.productId,
    orderId: order.orderId,
  })
  log(`ready: workspace ${workspaceId}`)
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    process.stderr.write(
      `[e2e setup] failed: ${error instanceof Error ? error.message : String(error)}\n`,
    )
    process.exit(1)
  })
