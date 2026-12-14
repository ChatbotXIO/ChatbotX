import { createHmac } from "node:crypto"
import path from "node:path"
import { integration as smtpIntegration } from "@chatbotx.io/integration-smtp"
import { integration as tiktokIntegration } from "@chatbotx.io/integration-tiktok"
import {
  isVoiceTwilioAction,
  type VoiceTwilioRequestConfig,
  integration as voiceIntegration,
  voiceTwilioUrl,
} from "@chatbotx.io/integration-voice"
import { isValidTwilioSignature } from "@chatbotx.io/integration-voice/signature"
import { integration as zaloIntegration } from "@chatbotx.io/integration-zalo"
import { toZaloPersonalPayload } from "@chatbotx.io/integration-zalo-personal/runtime"
import type {
  IntegrationJobReceiveMessage,
  IntegrationJobVoiceCallStarted,
} from "@chatbotx.io/worker-config"
import { vi } from "vitest"
import {
  buildSmtpWorld,
  buildTiktokWorld,
  buildVoiceWorld,
  buildZaloPersonalWorld,
  buildZaloWorld,
  type Customer,
  type InboxFiltersWorld,
  memberReplies,
  type QueuedJob,
  runQueuedJobs,
  TWILIO_AUTH_TOKEN,
  VOICE_WEBHOOK_BASE,
  ZALO_APP_ID,
} from "./inbox-filters-world"
import { json, outboundHttp } from "./outbound-http"
import { CLIENT_SECRET } from "./post-channel-case-types"
import { numericId } from "./seed"

/**
 * One driver per channel for `inbox-filters-channels.chain.test.ts`: how a
 * customer message, the account's own message and a member's reply reach the
 * worker through the SAME path production uses, and the vendor answers the send
 * path needs. Every driver ends in the worker's real `receiveMessage` (the voice
 * call start in `processVoiceCallStarted`, which calls it).
 */

export type ChannelDriver = {
  /**
   * What the account's owner does outside the inbox once a conversation is
   * archived: a message of the business (never a customer message) or, for a
   * voice call, the provider's call-ended callback. Must not reopen.
   */
  afterArchive: (
    world: InboxFiltersWorld,
    customer: Customer,
    userId: string,
  ) => Promise<void>
  /** Faked vendor answers; called after `outboundHttp.reset()`. */
  arm: () => void
  /** A member of the workspace answering from the inbox; absent when the channel cannot be answered in a test. */
  answers?: (
    world: InboxFiltersWorld,
    customer: Customer,
    userId: string,
  ) => Promise<void>
  build: () => Promise<InboxFiltersWorld>
  /** The `channel` filter value. */
  channel: string
  customer: (name: string) => Customer
  /** The business's own message to a person who never wrote (a native-app message); absent when the channel has none. */
  echoOnly?: (world: InboxFiltersWorld, customer: Customer) => Promise<void>
  label: string
  /** A customer's message. `id` makes a re-delivery of an earlier event; returns the event id. */
  says: (
    world: InboxFiltersWorld,
    customer: Customer,
    text: string,
    options?: { id?: string },
  ) => Promise<string>
}

const memberAnswer =
  (replyText: string): NonNullable<ChannelDriver["answers"]> =>
  (world, customer, userId) =>
    memberReplies(world, customer, userId, replyText)

const capture = () => {
  const queued: QueuedJob[] = []
  return {
    queue: {
      add: (name: string, job: { data: unknown }) => {
        queued.push({ data: job.data, name })
        return Promise.resolve()
      },
    },
    queued,
  }
}

const requireJobs = (queued: QueuedJob[], what: string): QueuedJob[] => {
  if (queued.length === 0) {
    throw new Error(`${what} queued nothing`)
  }
  return queued
}

const messageNames = new Map<string, string>()
const customerNamed =
  (make: (name: string) => string) =>
  (name: string): Customer => {
    const psid = make(name)
    messageNames.set(psid, name)
    return { name, psid }
  }

const slug = (name: string) => name.toLowerCase().replaceAll(" ", ".")

// ---------------------------------------------------------------------------
// Zalo Official Account
// ---------------------------------------------------------------------------

const ZALO_USER_DETAIL = "https://openapi.zalo.me/v3.0/oa/user/detail"
const ZALO_SEND = "https://openapi.zalo.me/v3.0/oa/message/cs"

const zaloEvent = (
  world: InboxFiltersWorld,
  event: {
    customer: Customer
    eventName: "oa_send_text" | "user_send_text"
    msgId: string
    text: string
  },
) => {
  const fromCustomer = event.eventName === "user_send_text"
  return {
    app_id: ZALO_APP_ID,
    event_name: event.eventName,
    message: { msg_id: event.msgId, text: event.text },
    recipient: { id: fromCustomer ? world.pageId : event.customer.psid },
    sender: { id: fromCustomer ? event.customer.psid : world.pageId },
    timestamp: String(Date.now()),
  }
}

/** The OA webhook through the real integration handler, then the worker's `receiveMessage`. */
const deliverZalo = async (body: unknown): Promise<void> => {
  const { queue, queued } = capture()
  await zaloIntegration.handleRequest({
    config: { clientId: ZALO_APP_ID },
    queue,
    req: new Request("https://example.test/integrations/zalo/webhook", {
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    }),
  } as never)
  await runQueuedJobs(requireJobs(queued, "the Zalo webhook"))
}

export const zaloDriver: ChannelDriver = {
  afterArchive: async (world, customer) =>
    await deliverZalo(
      zaloEvent(world, {
        customer,
        eventName: "oa_send_text",
        msgId: `oa_${numericId()}`,
        text: "Sent from the Zalo OA app",
      }),
    ),
  answers: memberAnswer("We are on it"),
  arm: () => {
    outboundHttp.on("GET", ZALO_USER_DETAIL, (request) => {
      const query = new URL(request.url).searchParams.get("data") ?? "{}"
      const userId = (JSON.parse(query) as { user_id?: string }).user_id ?? ""
      return json({
        data: {
          display_name: messageNames.get(userId) ?? "Zalo user",
          user_id: userId,
        },
        error: 0,
        message: "Success",
      })
    })
    outboundHttp.on("POST", ZALO_SEND, () =>
      json({
        data: { message_id: `zm_${numericId()}`, user_id: "ignored" },
        error: 0,
        message: "Success",
      }),
    )
  },
  build: buildZaloWorld,
  channel: "zalo",
  customer: customerNamed(() => `zu${numericId()}`),
  echoOnly: async (world, customer) =>
    await deliverZalo(
      zaloEvent(world, {
        customer,
        eventName: "oa_send_text",
        msgId: `oa_${numericId()}`,
        text: "Hello, this is the shop",
      }),
    ),
  label: "Zalo Official Account (`zalo`)",
  says: async (world, customer, text, options) => {
    const msgId = options?.id ?? `zm_${numericId()}`
    await deliverZalo(
      zaloEvent(world, {
        customer,
        eventName: "user_send_text",
        msgId,
        text,
      }),
    )
    return msgId
  },
}

// ---------------------------------------------------------------------------
// Zalo personal account
// ---------------------------------------------------------------------------

/** ThreadType.User of the Zalo Web client (1:1 chat). */
const ZALO_THREAD_USER = 0

/**
 * The listener's `message` callback, decoded: a Zalo Web client message goes
 * through the package's own `toZaloPersonalPayload` (what the listener hands to
 * `enqueueMessage`), then the job the worker builds from it (an owner's own
 * message is an echo on the low queue), then the worker's `receiveMessage`.
 */
const deliverZaloPersonal = async (
  world: InboxFiltersWorld,
  customer: Customer,
  message: { fromSelf: boolean; msgId: string; text: string },
): Promise<void> => {
  const payload = toZaloPersonalPayload(
    {
      data: {
        cliMsgId: numericId(),
        content: message.text,
        dName: customer.name,
        msgId: message.msgId,
        msgType: "webchat",
        ts: String(Date.now()),
      },
      isSelf: message.fromSelf,
      threadId: customer.psid,
      type: ZALO_THREAD_USER,
    } as never,
    world.pageId,
  )
  if (!payload) {
    throw new Error("the Zalo personal listener dropped the message")
  }
  await runQueuedJobs([
    {
      data: {
        integrationIdentifier: world.pageId,
        integrationType: "zaloPersonal",
        payload,
      } satisfies IntegrationJobReceiveMessage["data"],
      name: payload.fromSelf ? "incomingMessageEcho" : "incomingMessage",
    },
  ])
}

export const zaloPersonalDriver: ChannelDriver = {
  afterArchive: async (world, customer) =>
    await deliverZaloPersonal(world, customer, {
      fromSelf: true,
      msgId: `zp_${numericId()}`,
      text: "Typed on the phone",
    }),
  // The owner's own message is the only human answer a test can make: a send
  // needs a live Zalo Web login.
  answers: async (world, customer) =>
    await deliverZaloPersonal(world, customer, {
      fromSelf: true,
      msgId: `zp_${numericId()}`,
      text: "Answering from my phone",
    }),
  arm: () => undefined,
  build: buildZaloPersonalWorld,
  channel: "zaloPersonal",
  customer: customerNamed(() => `zpu${numericId()}`),
  echoOnly: async (world, customer) =>
    await deliverZaloPersonal(world, customer, {
      fromSelf: true,
      msgId: `zp_${numericId()}`,
      text: "Hi, I am writing first",
    }),
  label: "Zalo personal account (`zaloPersonal`)",
  says: async (world, customer, text, options) => {
    const msgId = options?.id ?? `zp_${numericId()}`
    await deliverZaloPersonal(world, customer, {
      fromSelf: false,
      msgId,
      text,
    })
    return msgId
  },
}

// ---------------------------------------------------------------------------
// Email (SMTP inbox, inbound-parse webhook)
// ---------------------------------------------------------------------------

/** Root Message-ID of each sender's thread: later mails of that sender reply to it. */
const emailRoots = new Map<string, string>()

const rawMail = (
  world: InboxFiltersWorld,
  mail: { fromAddress: string; fromName: string; id: string; text: string },
): string => {
  const root = emailRoots.get(mail.fromAddress)
  const isReply = root !== undefined && root !== mail.id
  return [
    `From: ${mail.fromName} <${mail.fromAddress}>`,
    `To: ${world.pageId}`,
    `Subject: ${isReply ? "Re: " : ""}Where is my order?`,
    `Message-ID: ${mail.id}`,
    ...(isReply ? [`In-Reply-To: ${root}`, `References: ${root}`] : []),
    "Content-Type: text/plain; charset=utf-8",
    "",
    mail.text,
  ].join("\r\n")
}

/**
 * The relay's inbound-parse POST (raw MIME source in the `email` field) through
 * the real integration handler, then the worker's `receiveMessage`. The IMAP
 * poller queues the same `incomingMessage` job, so one path covers both.
 */
const deliverEmail = async (
  world: InboxFiltersWorld,
  raw: string,
): Promise<void> => {
  const { queue, queued } = capture()
  const body = new FormData()
  body.set("email", raw)
  await smtpIntegration.handleRequest({
    config: { inboxId: world.inboxId, provider: "sendgrid" },
    queue,
    req: new Request("https://example.test/integrations/smtp/webhook/token", {
      body,
      method: "POST",
    }),
  } as never)
  await runQueuedJobs(requireJobs(queued, "the inbound-parse webhook"))
}

/** The mail library the SMTP integration sends with: its own ESM copy, loaded by path so the spy hits the very object it calls. */
const loadMailTransport = async (): Promise<{
  createTransport: (...args: unknown[]) => unknown
}> => {
  const file = path.resolve(
    process.cwd(),
    "../../integrations/smtp/node_modules/nodemailer/dist/esm/nodemailer.js",
  )
  return (await import(/* @vite-ignore */ file)).default
}

/** A member's reply through the chat worker, with the SMTP server's acceptance faked (no network). */
const emailMemberReplies: NonNullable<ChannelDriver["answers"]> = async (
  world,
  customer,
  userId,
) => {
  const spy = vi
    .spyOn(await loadMailTransport(), "createTransport")
    .mockReturnValue({
      sendMail: () => Promise.resolve({ accepted: [customer.psid] }),
    })
  try {
    await memberReplies(world, customer, userId, "Your parcel ships today")
  } finally {
    spy.mockRestore()
  }
}

export const emailDriver: ChannelDriver = {
  afterArchive: emailMemberReplies,
  answers: emailMemberReplies,
  arm: () => undefined,
  build: buildSmtpWorld,
  channel: "smtp",
  customer: customerNamed((name) => `${slug(name)}.${numericId()}@mail.test`),
  label: "Email (`smtp`)",
  says: async (world, customer, text, options) => {
    const id = options?.id ?? `<${numericId()}@mail.test>`
    if (!emailRoots.has(customer.psid)) {
      emailRoots.set(customer.psid, id)
    }
    await deliverEmail(
      world,
      rawMail(world, {
        fromAddress: customer.psid,
        fromName: customer.name,
        id,
        text,
      }),
    )
    return id
  },
}

/** Mail the channel must not ingest: sent from the inbox's own address, or an auto-reply. */
export const deliverIgnoredEmail = async (
  world: InboxFiltersWorld,
  kind: "autoReply" | "ownAddress",
  customer: Customer,
): Promise<void> => {
  const id = `<${numericId()}@mail.test>`
  const from = kind === "ownAddress" ? world.pageId : customer.psid
  await deliverEmail(
    world,
    [
      `From: ${customer.name} <${from}>`,
      `To: ${kind === "ownAddress" ? customer.psid : world.pageId}`,
      "Subject: Automatic reply",
      `Message-ID: ${id}`,
      ...(kind === "autoReply" ? ["Auto-Submitted: auto-replied"] : []),
      "Content-Type: text/plain; charset=utf-8",
      "",
      "I am away until Monday",
    ].join("\r\n"),
  )
}

// ---------------------------------------------------------------------------
// TikTok
// ---------------------------------------------------------------------------

export const TIKTOK_BUSINESS_API =
  "https://business-api.tiktok.com/open_api/v1.3/"

/** TikTok's signed `TikTok-Signature: t=<seconds>,s=<hmac>` webhook through the real handler. */
export const deliverTiktok = async (
  world: InboxFiltersWorld,
  event: { content: string; event: string },
): Promise<QueuedJob[]> => {
  const { queue, queued } = capture()
  const body = JSON.stringify({
    client_key: "e2e-client-key",
    content: event.content,
    create_time: Math.floor(Date.now() / 1000),
    event: event.event,
    user_openid: world.pageId,
  })
  const timestamp = Math.floor(Date.now() / 1000)
  const signature = createHmac("sha256", CLIENT_SECRET)
    .update(`${timestamp}.${body}`)
    .digest("hex")
  await tiktokIntegration.handleRequest({
    config: { clientSecret: CLIENT_SECRET, openId: world.pageId },
    queue,
    req: new Request("https://example.test/api/integrations/tiktok/webhook", {
      body,
      headers: { "TikTok-Signature": `t=${timestamp},s=${signature}` },
      method: "POST",
    }),
  } as never)
  return queued
}

const tiktokDm = (
  world: InboxFiltersWorld,
  dm: {
    customer: Customer
    fromCustomer: boolean
    messageId: string
    text: string
  },
) => {
  const customerUser = { id: dm.customer.psid, role: "personal_account" }
  const businessUser = { id: world.pageId, role: "business_account" }
  return JSON.stringify({
    conversation_id: `conv-${dm.customer.psid}`,
    from: dm.fromCustomer ? dm.customer.name : "shop",
    from_user: dm.fromCustomer ? customerUser : businessUser,
    message_id: dm.messageId,
    text: { body: dm.text },
    timestamp: Date.now(),
    to: dm.fromCustomer ? "shop" : dm.customer.name,
    to_user: dm.fromCustomer ? businessUser : customerUser,
    type: "text",
    unique_identifier: dm.customer.psid,
  })
}

const deliverTiktokDm = async (
  world: InboxFiltersWorld,
  dm: Parameters<typeof tiktokDm>[1],
): Promise<void> => {
  const queued = await deliverTiktok(world, {
    content: tiktokDm(world, dm),
    event: dm.fromCustomer ? "im_receive_msg" : "im_send_msg",
  })
  await runQueuedJobs(requireJobs(queued, "the TikTok webhook"))
}

const tiktokEchoOnly: NonNullable<ChannelDriver["echoOnly"]> = (
  world,
  customer,
) =>
  deliverTiktokDm(world, {
    customer,
    fromCustomer: false,
    messageId: `tt_${numericId()}`,
    text: "Hello from the shop app",
  })

export const tiktokDriver: ChannelDriver = {
  afterArchive: tiktokEchoOnly,
  answers: memberAnswer("Thanks for asking"),
  arm: () => {
    outboundHttp.on(
      "POST",
      `${TIKTOK_BUSINESS_API}business/message/send/`,
      () =>
        json({
          code: 0,
          data: { message: { message_id: `tt_${numericId()}` } },
          message: "OK",
          request_id: "2026112010153000E2E",
        }),
    )
  },
  build: buildTiktokWorld,
  channel: "tiktok",
  customer: customerNamed(() => `+tt${numericId()}`),
  echoOnly: tiktokEchoOnly,
  label: "TikTok direct messages (`tiktok`)",
  says: async (world, customer, text, options) => {
    const messageId = options?.id ?? `tt_${numericId()}`
    await deliverTiktokDm(world, {
      customer,
      fromCustomer: true,
      messageId,
      text,
    })
    return messageId
  },
}

// ---------------------------------------------------------------------------
// Voice (Twilio)
// ---------------------------------------------------------------------------

const TWILIO_CALLS = "api.twilio.com"

/** Twilio's request signature: HMAC-SHA1 of the URL plus the sorted form fields, base64. */
const twilioSignature = (url: string, params: Record<string, string>) =>
  createHmac("sha1", TWILIO_AUTH_TOKEN)
    .update(
      Object.keys(params)
        .sort()
        .reduce((acc, key) => acc + key + params[key], url),
    )
    .digest("base64")

/** A Twilio voice webhook (`voice` = call answered, `status` = call callback) as the builder route runs it. */
const postTwilio = async (
  world: InboxFiltersWorld,
  action: string,
  params: Record<string, string>,
): Promise<QueuedJob[]> => {
  if (!isVoiceTwilioAction(action)) {
    throw new Error(`unknown voice action ${action}`)
  }
  const url = voiceTwilioUrl(VOICE_WEBHOOK_BASE, world.inboxId, action)
  const signature = twilioSignature(url, params)
  const { queue, queued } = capture()
  const config: VoiceTwilioRequestConfig = {
    action,
    baseUrl: VOICE_WEBHOOK_BASE,
    inboxId: world.inboxId,
    loadPendingChallenge: () => Promise.resolve(false),
    now: Date.now(),
    verifySignature: (signedUrl, form) =>
      isValidTwilioSignature({
        authToken: TWILIO_AUTH_TOKEN,
        params: form,
        signature,
        url: signedUrl,
      }),
    workspaceId: world.workspaceId,
  }
  await voiceIntegration.handleRequest({
    config: config as never,
    queue,
    req: new Request(url, {
      body: new URLSearchParams(params),
      headers: { "x-twilio-signature": signature },
      method: "POST",
    }),
  } as never)
  return queued
}

/** The `voiceCallStarted` job of each call, kept so a re-delivery of the job runs the same data again. */
const callJobs = new Map<string, IntegrationJobVoiceCallStarted["data"]>()
/** The call each customer made last (so the status callback names it). */
const lastCall = new Map<string, string>()

const runCallStarted = async (
  data: IntegrationJobVoiceCallStarted["data"],
): Promise<void> => {
  const { processVoiceCallStarted } = await import(
    "../../../src/integration/handlers/voice-call-started"
  )
  await processVoiceCallStarted(data)
}

export const voiceDriver: ChannelDriver = {
  // The call-ended callback: the provider's "completed" status for the call.
  afterArchive: async (world, customer) => {
    const callId = lastCall.get(customer.psid)
    if (!callId) {
      throw new Error("no call to end")
    }
    const queued = await postTwilio(world, "status", {
      CallSid: callId,
      CallStatus: "completed",
      From: customer.psid,
      To: world.pageId,
    })
    if (queued.length > 0) {
      throw new Error("the status callback must queue nothing")
    }
  },
  arm: () => {
    outboundHttp.onHost("POST", TWILIO_CALLS, () =>
      json({ sid: "CA-e2e", status: "in-progress" }),
    )
  },
  build: buildVoiceWorld,
  channel: "voice",
  customer: customerNamed(() => `+1415${numericId().slice(-7)}`),
  label: "Voice calls (`voice`)",
  says: async (world, customer, _text, options) => {
    const known = options?.id ? callJobs.get(options.id) : undefined
    if (known) {
      // A queue re-delivery of the same `voiceCallStarted` job.
      await runCallStarted(known)
      return options?.id as string
    }
    const callId = `CA${numericId()}`
    const queued = await postTwilio(world, "voice", {
      CallSid: callId,
      CallStatus: "ringing",
      From: customer.psid,
      To: world.pageId,
    })
    const [job] = requireJobs(queued, "the Twilio voice webhook")
    const data = job?.data as IntegrationJobVoiceCallStarted["data"]
    callJobs.set(callId, data)
    lastCall.set(customer.psid, callId)
    await runCallStarted(data)
    return callId
  },
}
