import { createHash } from "node:crypto"
import type { HandleRequestProps, WebhookSecretProof } from "@chatbotx.io/sdk"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { webhookHandler } from "../src/handlers/webhook"
import type { ZaloConfig } from "../src/schema/definition"

const warn = vi.hoisted(() => vi.fn())
vi.mock("../src/lib/logger", () => ({ logger: { info: vi.fn(), warn } }))

const APP_ID = "app-1"
const SECRET = "oa-secret-key"
const TIMESTAMP = "1760000000000"
const MAX_AGE_MS = 12 * 60 * 60 * 1000

const userToOa = { sender: { id: "user-1" }, recipient: { id: "oa-1" } }
const oaToUser = { sender: { id: "oa-1" }, recipient: { id: "user-1" } }

/** One event of every kind that reaches a queue, with the job it becomes. */
const MESSAGE_AND_TAG_EVENTS = [
  [
    "user_send_text",
    { ...userToOa, message: { msg_id: "m-1", text: "Chào shop 😀" } },
    "incomingMessage",
  ],
  [
    "oa_send_text",
    { ...oaToUser, message: { msg_id: "m-2", text: "reply" } },
    "incomingMessageEcho",
  ],
  [
    "user_seen_message",
    { ...userToOa, message: { msg_ids: ["m-2"] } },
    "contactMarkAsRead",
  ],
  [
    "add_user_to_tag",
    { oa_id: "oa-1", tag: { name: "vip", user_ids: ["user-1"] } },
    "channelLabelChange",
  ],
] as const

const FOLLOW_EVENT = [
  "follow",
  { oa_id: "oa-1", follower: { id: "user-1" } },
  "channelAudienceEvent",
] as const

const macOf = (rawBody: string, secret = SECRET, timestamp = TIMESTAMP) =>
  `mac=${createHash("sha256")
    .update(`${APP_ID}${rawBody}${timestamp}${secret}`)
    .digest("hex")}`

const deliver = async (
  eventName: string,
  fields: object,
  {
    signatureOf = macOf,
    verifyToken = SECRET,
    appId = APP_ID,
    indent,
    webhookSecretProof,
  }: {
    signatureOf?: (rawBody: string) => string | undefined
    verifyToken?: string
    appId?: string
    indent?: number
    webhookSecretProof?: WebhookSecretProof
  } = {},
) => {
  const add = vi.fn()
  const rawBody = JSON.stringify(
    {
      app_id: appId,
      event_name: eventName,
      timestamp: TIMESTAMP,
      ...fields,
    },
    null,
    indent,
  )
  const signature = signatureOf(rawBody)
  const response = webhookHandler({
    config: { clientId: APP_ID, verifyToken, webhookSecretProof },
    req: new Request("https://example.com/webhook", {
      method: "POST",
      body: rawBody,
      headers: signature ? { "X-ZEvent-Signature": signature } : {},
    }),
    queue: { add },
  } as unknown as HandleRequestProps<ZaloConfig>)
  return { add, response, settled: await Promise.allSettled([response]) }
}

// `isProven` is the cached flag, `isCurrentlyProven` the stored state.
const secretProof = (isProven: boolean, isCurrentlyProven = isProven) => ({
  isProven,
  markProven: vi.fn(async () => undefined),
  isCurrentlyProven: vi.fn(async () => isCurrentlyProven),
})

const INVALID_SIGNATURES = [
  ["missingSignature", { signatureOf: () => undefined }],
  ["missingSignature", { signatureOf: () => "mac=not-a-hash" }],
  ["missingSecret", { verifyToken: "" }],
  ["mismatch", { signatureOf: (body: string) => macOf(body, "made-up") }],
  ["mismatch", { signatureOf: (body: string) => macOf(`${body} `) }],
] as const

describe("zalo webhook signature", () => {
  beforeEach(() => {
    warn.mockClear()
    vi.useFakeTimers({ now: Number(TIMESTAMP), toFake: ["Date"] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test.each([
    ...MESSAGE_AND_TAG_EVENTS,
    FOLLOW_EVENT,
  ])("queues a signed %s without a warning", async (eventName, fields, job) => {
    const { add, response } = await deliver(eventName, fields)

    await expect(response).resolves.toBe("ok")
    expect(add).toHaveBeenCalledTimes(1)
    expect(add).toHaveBeenCalledWith(job, expect.anything())
    expect(warn).not.toHaveBeenCalled()
  })

  test("checks the body as received, not re-serialized", async () => {
    const [eventName, fields] = MESSAGE_AND_TAG_EVENTS[0]

    await deliver(eventName, fields, { indent: 2 })

    expect(warn).not.toHaveBeenCalled()
  })

  test("queues a signed event at the age limit", async () => {
    vi.setSystemTime(Number(TIMESTAMP) + MAX_AGE_MS)

    for (const [eventName, fields, job] of MESSAGE_AND_TAG_EVENTS) {
      const { add } = await deliver(eventName, fields)

      expect(add).toHaveBeenCalledWith(job, expect.anything())
    }
    expect(warn).not.toHaveBeenCalled()
  })

  test.each([
    ...MESSAGE_AND_TAG_EVENTS,
    FOLLOW_EVENT,
  ])("acknowledges and drops a signed %s past the age limit", async (eventName, fields) => {
    vi.setSystemTime(Number(TIMESTAMP) + MAX_AGE_MS + 1)
    const webhookSecretProof = secretProof(false)

    const { add, response } = await deliver(eventName, fields, {
      webhookSecretProof,
    })

    await expect(response).resolves.toBe("ok")
    expect(add).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(webhookSecretProof.markProven).not.toHaveBeenCalled()
  })

  test.each([
    undefined,
    "",
    "0",
    "not-a-time",
  ])("queues a signed event with the unreadable timestamp %o", async (timestamp) => {
    const [eventName, fields, job] = MESSAGE_AND_TAG_EVENTS[0]

    const { add } = await deliver(
      eventName,
      { ...fields, timestamp },
      { signatureOf: (body) => macOf(body, SECRET, String(timestamp)) },
    )

    expect(add).toHaveBeenCalledWith(job, expect.anything())
    expect(warn).not.toHaveBeenCalled()
  })

  describe.each(INVALID_SIGNATURES)("%s (%o)", (reason, options) => {
    test.each([
      ["no secret that can be proven", undefined],
      ["a secret not proven yet", secretProof(false)],
      [
        "a cached proof the stored credential does not have",
        secretProof(true, false),
      ],
    ])("is still queued, with a warning, for %s", async (_state, webhookSecretProof) => {
      for (const [eventName, fields, job] of MESSAGE_AND_TAG_EVENTS) {
        warn.mockClear()

        const { add } = await deliver(eventName, fields, {
          ...options,
          webhookSecretProof,
        })

        expect(add).toHaveBeenCalledWith(job, expect.anything())
        expect(warn).toHaveBeenCalledTimes(1)
        expect(warn.mock.calls[0][0]).toEqual({
          appId: APP_ID,
          eventName,
          reason,
          isDropped: false,
        })
      }
      if (webhookSecretProof) {
        expect(webhookSecretProof.markProven).not.toHaveBeenCalled()
      }
    })

    test.each(
      MESSAGE_AND_TAG_EVENTS,
    )("%s is acknowledged and dropped once the secret is proven", async (eventName, fields) => {
      for (const webhookSecretProof of [
        secretProof(true),
        // The cache can still say "not proven" after the key was proven.
        secretProof(false, true),
      ]) {
        warn.mockClear()

        const { add, response } = await deliver(eventName, fields, {
          ...options,
          webhookSecretProof,
        })

        await expect(response).resolves.toBe("ok")
        expect(add).not.toHaveBeenCalled()
        expect(warn.mock.calls[0][0]).toMatchObject({ reason, isDropped: true })
      }
    })

    test("follow is dropped without reading the stored state", async () => {
      const [eventName, fields] = FOLLOW_EVENT
      const unproven = secretProof(false)

      const { add, response } = await deliver(eventName, fields, {
        ...options,
        webhookSecretProof: unproven,
      })

      await expect(response).resolves.toBe("ok")
      expect(add).not.toHaveBeenCalled()
      expect(warn).toHaveBeenCalledTimes(1)
      expect(unproven.isCurrentlyProven).not.toHaveBeenCalled()
    })
  })

  test("the first valid signature proves the secret; later ones do not write again", async () => {
    const [eventName, fields, job] = MESSAGE_AND_TAG_EVENTS[0]
    const unproven = secretProof(false)
    const proven = secretProof(true)

    const first = await deliver(eventName, fields, {
      webhookSecretProof: unproven,
    })
    await deliver(eventName, fields, { webhookSecretProof: proven })

    expect(unproven.markProven).toHaveBeenCalledTimes(1)
    expect(first.add).toHaveBeenCalledWith(job, expect.anything())
    expect(proven.markProven).not.toHaveBeenCalled()
    expect(proven.isCurrentlyProven).not.toHaveBeenCalled()
    expect(unproven.isCurrentlyProven).not.toHaveBeenCalled()
  })

  test.each([
    ...MESSAGE_AND_TAG_EVENTS,
    FOLLOW_EVENT,
  ])("refuses a %s of another app", async (eventName, fields) => {
    const { add, settled } = await deliver(eventName, fields, {
      appId: "another-app",
    })

    expect(settled[0].status).toBe("rejected")
    expect(add).not.toHaveBeenCalled()
  })
})
