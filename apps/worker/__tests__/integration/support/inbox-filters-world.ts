import {
  contactService,
  conversationService,
  listInboxMembership,
  listInboxPage,
  messageService,
  tagService,
} from "@chatbotx.io/business"
import { db, eq } from "@chatbotx.io/database/client"
import { flowModel, flowVersionModel } from "@chatbotx.io/database/schema"
import type { DisableBotStepSchema } from "@chatbotx.io/flow-config"
import { integration as messengerIntegration } from "@chatbotx.io/integration-messenger"
import { createId } from "@chatbotx.io/utils"
import type {
  IntegrationJobReceiveMessage,
  IntegrationJobRunFlowNode,
} from "@chatbotx.io/worker-config"
import { chatQueue, integrationQueue } from "@chatbotx.io/worker-config"
import { vi } from "vitest"
import { json, outboundHttp } from "./outbound-http"
import { signedMetaRequest } from "./post-channel-case-graph"
import {
  CLIENT_SECRET,
  META_VERSION,
  VERIFY_TOKEN,
} from "./post-channel-case-types"
import {
  numericId,
  seedMessengerChannel,
  seedSmtpChannel,
  seedTiktokChannel,
  seedVoiceChannel,
  seedWorkspace,
  seedZaloChannel,
  seedZaloPersonalChannel,
} from "./seed"

/**
 * Shared pieces of the `inbox-filters-*.chain.test.ts` files: a Messenger page
 * in a fresh workspace, signed webhook delivery through the REAL integration
 * handler, the worker's real handlers for what it queued, and the list read
 * through the same entry point the public and private lists use.
 */

export type InboxFiltersWorld = {
  inboxId: string
  ownerId: string
  pageId: string
  workspaceId: string
}

export type ListFilters = Parameters<typeof listInboxPage>[0]["filters"]

const metaConfig = { clientSecret: CLIENT_SECRET, verifyToken: VERIFY_TOKEN }

export const buildMessengerWorld = async (): Promise<InboxFiltersWorld> => {
  const { owner, workspace } = await seedWorkspace()
  const pageId = numericId()
  const channel = await seedMessengerChannel(workspace.id, pageId)
  return {
    inboxId: channel.inboxId,
    ownerId: owner.id,
    pageId,
    workspaceId: workspace.id,
  }
}

/**
 * One connected account of another channel in a fresh workspace. `pageId` holds
 * the channel's own account identifier (OA id, Zalo uid, from address, TikTok
 * open id, phone number), which the integration webhook carries.
 */
const channelWorld = async (
  seed: (
    workspaceId: string,
  ) => Promise<{ accountId: string; inboxId: string }>,
): Promise<InboxFiltersWorld> => {
  const { owner, workspace } = await seedWorkspace()
  const { accountId, inboxId } = await seed(workspace.id)
  return {
    inboxId,
    ownerId: owner.id,
    pageId: accountId,
    workspaceId: workspace.id,
  }
}

/** The OAuth app a Zalo webhook must carry (`app_id`). */
export const ZALO_APP_ID = "e2e-zalo-app"

export const buildZaloWorld = (): Promise<InboxFiltersWorld> =>
  channelWorld(async (workspaceId) => {
    const accountId = numericId()
    return {
      accountId,
      ...(await seedZaloChannel(workspaceId, accountId, ZALO_APP_ID)),
    }
  })

export const buildZaloPersonalWorld = (): Promise<InboxFiltersWorld> =>
  channelWorld(async (workspaceId) => {
    const accountId = numericId()
    return {
      accountId,
      ...(await seedZaloPersonalChannel(workspaceId, accountId)),
    }
  })

export const buildSmtpWorld = (): Promise<InboxFiltersWorld> =>
  channelWorld(async (workspaceId) => {
    const accountId = `support-${numericId()}@shop.example.test`
    return { accountId, ...(await seedSmtpChannel(workspaceId, accountId)) }
  })

export const buildTiktokWorld = (): Promise<InboxFiltersWorld> =>
  channelWorld(async (workspaceId) => {
    const accountId = numericId()
    const seeded = await seedTiktokChannel(workspaceId, accountId, [
      "comment.list",
      "comment.list.manage",
      "message.list.read",
      "message.list.send",
      "message.list.manage",
      "video.list",
    ])
    return { accountId, inboxId: seeded.inboxId }
  })

/** The Twilio account the voice world is signed with (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` in the driver). */
export const TWILIO_ACCOUNT_SID = "AC00000000000000000000000000000000"
export const TWILIO_AUTH_TOKEN = "e2e-twilio-auth-token"
export const VOICE_WEBHOOK_BASE = "https://voice.example.test"

export const buildVoiceWorld = (): Promise<InboxFiltersWorld> =>
  channelWorld(async (workspaceId) => {
    const accountId = `+1555${numericId().slice(-7)}`
    const { encryptUtils } = await import("@chatbotx.io/encryption")
    const seeded = await seedVoiceChannel(workspaceId, accountId, {
      accountSid: TWILIO_ACCOUNT_SID,
      authTokenEncrypted: JSON.stringify(
        await encryptUtils.encryptText(TWILIO_AUTH_TOKEN),
      ),
      webhookBaseUrl: VOICE_WEBHOOK_BASE,
    })
    return { accountId, inboxId: seeded.inboxId }
  })

export type QueuedJob = { data: unknown; name: string }

/** A signed Messenger webhook through the real handler; returns every job it queued. */
export const deliverMessengerBody = async (
  body: unknown,
): Promise<QueuedJob[]> => {
  const raw = JSON.stringify(body)
  const queued: QueuedJob[] = []
  await messengerIntegration.handleRequest({
    config: metaConfig,
    queue: {
      add: (name: string, job: { data: unknown }) => {
        queued.push({ data: job.data, name })
        return Promise.resolve()
      },
    },
    req: signedMetaRequest(
      "https://example.test/api/integrations/messenger/webhook",
      raw,
    ),
  } as never)
  return queued
}

/** Fakes the Graph profile read of a customer (the page-scoped id). */
export const armProfile = (psid: string, name: string): void => {
  const [first = name, ...rest] = name.split(" ")
  outboundHttp.on(
    "GET",
    `https://graph.facebook.com/${META_VERSION}/${psid}`,
    () =>
      json({
        first_name: first,
        id: psid,
        last_name: rest.join(" "),
        name,
      }),
  )
}

export const newCustomer = (name: string) => {
  const psid = numericId()
  armProfile(psid, name)
  return { name, psid }
}
export type Customer = ReturnType<typeof newCustomer>

type MessagingEvent = Record<string, unknown>

const pageEntry = (
  world: InboxFiltersWorld,
  at: Date,
  event: MessagingEvent,
) => ({
  entry: [
    {
      id: world.pageId,
      messaging: [{ timestamp: at.getTime(), ...event }],
      time: at.getTime(),
    },
  ],
  object: "page",
})

export const customerMessageBody = (
  world: InboxFiltersWorld,
  customer: Customer,
  at: Date,
  message: { mid?: string; referral?: Record<string, unknown>; text: string },
) =>
  pageEntry(world, at, {
    message: {
      mid: message.mid ?? `m_${numericId()}`,
      text: message.text,
      ...(message.referral ? { referral: message.referral } : {}),
    },
    recipient: { id: world.pageId },
    sender: { id: customer.psid },
  })

/** Meta's Page Inbox app id (`META_FIRST_PARTY_ECHO_APP_IDS`): a reply typed in the native app. */
export const FIRST_PARTY_APP_ID = 26_390_203_743_090

/** The page's own message mirrored back (a reply typed in the native app). */
export const pageEchoBody = (
  world: InboxFiltersWorld,
  customer: Customer,
  at: Date,
  message: { appId?: number; mid?: string; text: string },
) =>
  pageEntry(world, at, {
    message: {
      app_id: message.appId ?? FIRST_PARTY_APP_ID,
      is_echo: true,
      mid: message.mid ?? `m_${numericId()}`,
      text: message.text,
    },
    recipient: { id: customer.psid },
    sender: { id: world.pageId },
  })

/** Runs the worker's real handler for each queued job a webhook produced. */
export const runQueuedJobs = async (jobs: QueuedJob[]): Promise<void> => {
  const { receiveMessage } = await import(
    "../../../src/integration/handlers/received-message"
  )
  for (const job of jobs) {
    if (job.name === "incomingMessage" || job.name === "incomingMessageEcho") {
      await receiveMessage(job.data as IntegrationJobReceiveMessage["data"])
    } else {
      throw new Error(`unhandled queued job ${job.name}`)
    }
  }
}

export const deliver = async (body: unknown): Promise<void> => {
  const jobs = await deliverMessengerBody(body)
  if (jobs.length === 0) {
    throw new Error("the webhook queued nothing")
  }
  await runQueuedJobs(jobs)
}

export const customerSays = async (
  world: InboxFiltersWorld,
  customer: Customer,
  at: Date,
  text: string,
  extra: { mid?: string; referral?: Record<string, unknown> } = {},
) => {
  await deliver(customerMessageBody(world, customer, at, { text, ...extra }))
  return await conversationOf(world, customer)
}

export const pageReplies = async (
  world: InboxFiltersWorld,
  customer: Customer,
  at: Date,
  text: string,
  appId?: number,
) => {
  await deliver(pageEchoBody(world, customer, at, { appId, text }))
}

/** The contact's direct conversation, resolved from the provider id the webhook carried. */
export const conversationOf = async (
  world: InboxFiltersWorld,
  customer: Customer,
) => {
  const contactInbox = await db.query.contactInboxModel.findFirst({
    where: { inboxId: world.inboxId, sourceId: customer.psid },
  })
  if (!contactInbox) {
    throw new Error(`no contact inbox for ${customer.name}`)
  }
  const conversation = await db.query.conversationModel.findFirst({
    where: {
      contactId: contactInbox.contactId,
      workspaceId: world.workspaceId,
    },
  })
  if (!conversation) {
    throw new Error(`no conversation for ${customer.name}`)
  }
  return {
    contactId: contactInbox.contactId,
    conversation,
    id: conversation.id,
  }
}

type ListOptions = {
  includeEmailAndPhone?: boolean
  limit?: number
  /** A member's chat scope, AND-ed onto the whole query as the mobile API does. */
  scopeWhere?: Record<string, unknown>
}

/** The list the API serves, as the ids it returns, in order. */
export const listIds = async (
  world: InboxFiltersWorld,
  filters: ListFilters = {},
  options: ListOptions = {},
): Promise<string[]> => {
  const page = await listInboxPage({
    access: {
      includeEmailAndPhone: options.includeEmailAndPhone ?? true,
      scopeWhere: options.scopeWhere,
    },
    cursor: null,
    filters,
    limit: options.limit ?? 200,
    with: {},
    workspaceId: world.workspaceId,
  })
  return page.rows.map((row) => row.id)
}

/** Membership read for the same filters: which of `ids` the list would show. */
export const membershipIds = async (
  world: InboxFiltersWorld,
  filters: ListFilters,
  ids: string[],
): Promise<string[]> => {
  const rows = await listInboxMembership({
    access: { includeEmailAndPhone: true },
    conversationIds: ids,
    filters,
    workspaceId: world.workspaceId,
  })
  return rows.map((row) => row.id)
}

/** Page-scoped id of whoever wrote a comment: what Graph answers as `recipient_id` to a private reply. */
const commentAuthors = new Map<string, string>()
export const registerCommentAuthor = (
  commentId: string,
  psid: string,
): void => {
  commentAuthors.set(commentId, psid)
}

/** Fakes the Graph send of a page message and of a private reply; every call is recorded by `outboundHttp`. */
export const armSend = (pageIds: string[] = []): void => {
  const respond = (request: Request) =>
    request
      .clone()
      .json()
      .then((body: { recipient?: { comment_id?: string; id?: string } }) =>
        json({
          message_id: `m_${numericId()}`,
          recipient_id:
            body.recipient?.id ??
            commentAuthors.get(body.recipient?.comment_id ?? "") ??
            "unknown",
        }),
      )
  outboundHttp.on(
    "POST",
    `https://graph.facebook.com/${META_VERSION}/me/messages`,
    respond,
  )
  // A private reply to a comment is sent through `/{pageId}/messages`.
  for (const pageId of pageIds) {
    outboundHttp.on(
      "POST",
      `https://graph.facebook.com/${META_VERSION}/${pageId}/messages`,
      respond,
    )
  }
}

const rowsOf = async (world: InboxFiltersWorld, customer: Customer) => {
  const { contactId, conversation } = await conversationOf(world, customer)
  const contactInbox = await db.query.contactInboxModel.findFirst({
    where: { contactId, inboxId: world.inboxId, sourceId: customer.psid },
  })
  if (!contactInbox) {
    throw new Error(`no contact inbox for ${customer.name}`)
  }
  return { contactId, contactInbox, conversation }
}

type CreateOutgoingArgs = Parameters<typeof messageService.createOutgoing>[0]

/**
 * The real send path of a member's message: `createOutgoing` (what the public
 * `messages.create` route and the inbox call), then the chat worker's
 * `sendChannelMessage` handler for each job it queued, with only the Graph call
 * faked (`armSend`). Queue adds are captured, so nothing reaches Redis.
 */
const sendThroughChatWorker = async (
  args: CreateOutgoingArgs,
): Promise<void> => {
  const add = vi.spyOn(chatQueue, "add").mockResolvedValue("" as never)
  try {
    await messageService.createOutgoing(args)
    const { sendMessageToChannel } = await import(
      "../../../src/chat/handlers/send-message"
    )
    for (const [, job] of add.mock.calls) {
      const queued = job as {
        data: Parameters<typeof sendMessageToChannel>[0]
        type: string
      }
      if (queued.type === "sendChannelMessage") {
        await sendMessageToChannel(queued.data, 0, false)
      }
    }
  } finally {
    add.mockRestore()
  }
}

const memberOf = async (userId: string) => {
  const user = await db.query.userModel.findFirst({ where: { id: userId } })
  if (!user) {
    throw new Error("member not found")
  }
  return user
}

/** A member's reply from the Inbox. Needs `armSend()`. */
export const memberReplies = async (
  world: InboxFiltersWorld,
  customer: Customer,
  userId: string,
  text: string,
): Promise<void> => {
  const { conversation, contactInbox } = await rowsOf(world, customer)
  await sendThroughChatWorker({
    contactInbox,
    conversation,
    input: { text },
    sendFrom: "inbox",
    user: await memberOf(userId),
  })
}

/**
 * A member's PRIVATE reply to a comment: `createOutgoing` with `isPrivateReply`
 * aimed at the comment's message; the chat worker takes the private-reply marker,
 * sends `recipient.comment_id` through the faked Graph and records the activity.
 */
export const sendPrivateReply = async (
  world: InboxFiltersWorld,
  customer: Customer,
  commentConversationId: string,
  userId: string,
  text: string,
): Promise<void> => {
  const { contactInbox } = await rowsOf(world, customer)
  const conversation = await db.query.conversationModel.findFirst({
    where: { id: commentConversationId },
  })
  const parent = await db.query.messageModel.findFirst({
    where: { conversationId: commentConversationId, messageType: "incoming" },
  })
  if (!(conversation && parent)) {
    throw new Error("private reply: comment rows missing")
  }
  await sendThroughChatWorker({
    contactInbox,
    conversation,
    input: {
      isPrivateReply: true,
      replyToMessageCreatedAt: parent.createdAt,
      replyToMessageId: parent.id,
      text,
    },
    sendFrom: "inbox",
    user: await memberOf(userId),
  })
}

const TRIGGER = (handler: string, type: string) => ({
  triggerHandler: handler,
  triggerSource: "api",
  triggerType: type,
})

/**
 * The user actions, each through the service method the public API route (or
 * the builder action behind the inbox button) calls.
 */
export const inboxActions = (world: InboxFiltersWorld) => ({
  archive: async (customer: Customer) => {
    const { conversation } = await conversationOf(world, customer)
    await conversationService.archiveByIds({
      ids: [conversation.id],
      triggerContext: TRIGGER(
        "archiveConversationAction",
        "conversation_archived",
      ),
      workspaceId: world.workspaceId,
    })
  },
  assign: async (customer: Customer, assignedId: string | null) => {
    const { conversation } = await conversationOf(world, customer)
    await conversationService.assignOne({
      assignedId,
      conversation,
      triggerContext: {
        triggerHandler: "assignConversation",
        triggerSource: "api",
      },
      workspaceId: world.workspaceId,
    })
  },
  block: async (customer: Customer) => {
    const { contactId } = await conversationOf(world, customer)
    await contactService.blockAndRecord({
      id: contactId,
      workspaceId: world.workspaceId,
    })
  },
  disableBot: async (customer: Customer) => {
    const { conversation } = await conversationOf(world, customer)
    await conversationService.setBotEnabledByIds({
      botEnabled: false,
      botPauseReason: "manual",
      ids: [conversation.id],
      triggerContext: TRIGGER(
        "disableBotAction",
        "conversation_transferred_to_human",
      ),
      workspaceId: world.workspaceId,
    })
  },
  /** What the inbox does after a member sends (`disableBotAfterMemberReplyAction`). */
  disableBotAfterMemberReply: async (customer: Customer) => {
    const { conversation } = await conversationOf(world, customer)
    await conversationService.setBotEnabledByIds({
      botEnabled: false,
      botPauseReason: "memberReply",
      ids: [conversation.id],
      triggerContext: TRIGGER(
        "disableBotAfterMemberReplyAction",
        "conversation_transferred_to_human",
      ),
      workspaceId: world.workspaceId,
    })
  },
  enableBot: async (customer: Customer) => {
    const { conversation } = await conversationOf(world, customer)
    await conversationService.setBotEnabledByIds({
      botEnabled: true,
      ids: [conversation.id],
      triggerContext: TRIGGER(
        "enableBotAction",
        "conversation_transferred_to_bot",
      ),
      workspaceId: world.workspaceId,
    })
  },
  follow: async (customer: Customer, followed: boolean) => {
    const { conversation } = await conversationOf(world, customer)
    await conversationService.setFollowed({
      followed,
      id: conversation.id,
      triggerContext: TRIGGER(
        followed ? "followConversationAction" : "unfollowConversationAction",
        followed ? "conversation_followed" : "conversation_unfollowed",
      ),
      workspaceId: world.workspaceId,
    })
  },
  markRead: async (customer: Customer) => {
    const { conversation } = await conversationOf(world, customer)
    await conversationService.updateReadStatus({
      agentLastReadAt: new Date(),
      id: conversation.id,
      workspaceId: world.workspaceId,
    })
  },
  tag: async (customer: Customer, names: string[]) => {
    const { contactId } = await conversationOf(world, customer)
    await tagService.attachByNamesToContacts({
      contactIds: [contactId],
      names,
      workspaceId: world.workspaceId,
    })
  },
})

/** Tag ids by name, as `tags.list` returns them. */
export const tagIdsByName = async (
  world: InboxFiltersWorld,
  names: string[],
): Promise<Record<string, string>> => {
  const tags = await db.query.tagModel.findMany({
    where: { workspaceId: world.workspaceId },
  })
  return Object.fromEntries(
    names.map((name) => {
      const tag = tags.find((candidate) => candidate.name === name)
      if (!tag) {
        throw new Error(`no tag ${name}`)
      }
      return [name, tag.id]
    }),
  )
}

/** A flow whose start node holds one step. */
export const seedFlowWithStep = async (
  workspaceId: string,
  step: Record<string, unknown>,
  options: { published: boolean } = { published: true },
): Promise<{ flowId: string; nodeId: string }> => {
  const flowId = createId()
  const versionId = createId()
  const nodeId = createId()
  await db
    .insert(flowModel)
    .values({ id: flowId, name: "E2E flow", workspaceId })
  const version: typeof flowVersionModel.$inferInsert = {
    edges: [],
    flowId,
    id: versionId,
    isDraft: !options.published,
    isLatest: true,
    nodes: [
      {
        data: {
          details: {
            beforeStep: null,
            id: createId(),
            quickReplies: [],
            steps: [{ id: createId(), states: [], ...step }],
          },
          isStartNode: true,
        },
        id: nodeId,
        position: { x: 0, y: 0 },
        type: "node",
      },
    ],
    startNodeId: nodeId,
    workspaceId,
  }
  await db.insert(flowVersionModel).values(version)
  if (options.published) {
    await db
      .update(flowModel)
      .set({ currentVersionId: versionId })
      .where(eq(flowModel.id, flowId))
  }
  return { flowId, nodeId }
}

/**
 * Runs a REAL published flow that holds one step through the flow engine
 * (`runFlowNode`), for the customer's conversation. Queue adds are captured, so
 * nothing reaches Redis; steps that only change state (such as `disableBot`)
 * need no other job.
 */
export const runFlowWithStep = async (
  world: InboxFiltersWorld,
  customer: Customer,
  step: DisableBotStepSchema,
): Promise<void> => {
  const { conversation, contactInbox } = await rowsOf(world, customer)
  const { flowId, nodeId } = await seedFlowWithStep(world.workspaceId, step)
  const spies = [
    vi.spyOn(chatQueue, "add").mockResolvedValue("" as never),
    vi.spyOn(integrationQueue, "add").mockResolvedValue("" as never),
  ]
  try {
    const { runFlowNode } = await import(
      "../../../src/integration/handlers/flow"
    )
    await runFlowNode(
      {
        contactInboxId: contactInbox.id,
        conversationId: conversation.id,
        flowId,
        nodeId,
        startedByContactMessage: true,
      } satisfies IntegrationJobRunFlowNode["data"],
      { flowExecutionKey: `e2e.${createId()}` },
    )
  } finally {
    for (const spy of spies) {
      spy.mockRestore()
    }
  }
}
