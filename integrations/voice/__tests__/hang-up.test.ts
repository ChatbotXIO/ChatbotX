import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { beforeEach, describe, expect, it, vi } from "vitest"
import {
  contact,
  makeAudioCodesCtx,
  makeCtx,
  makeLink,
  makeStore,
} from "./helpers"

const store = vi.hoisted(() => ({}) as ReturnType<typeof makeStore>)
const link = vi.hoisted(() => ({}) as ReturnType<typeof makeLink>)
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  VOICE_HOLD_CAP_MS: 2000,
  voiceCallSessionStore: store,
  voiceAudioCodesLink: link,
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { decryptText: vi.fn(async () => "token") },
}))

import { hangUpCall, transferCall } from "../src/handlers/conversation/hang-up"

const CALL_URL = "https://api.twilio.com/2010-04-01/Accounts/AC1/Calls/CA1.json"
const HELD_THEN_HANGUP = /<Say[^>]*>Enter your number\.<\/Say><Hangup\/>/

beforeEach(() => {
  Object.assign(store, makeStore())
  Object.assign(link, makeLink())
})

describe("voice hangUpCall", () => {
  it("hangUpCall while playing queues a hangup item", async () => {
    store.findActiveCallId.mockResolvedValue("CA1")
    store.deliver.mockResolvedValue("queued")
    const bodies: string[] = []
    server.use(
      http.post(CALL_URL, async ({ request }) => {
        bodies.push(await request.text())
        return HttpResponse.json({})
      }),
    )

    await hangUpCall({ ctx: makeCtx(), data: { contact } })

    expect(store.deliver).toHaveBeenCalledWith("CA1", { kind: "hangup" }, null)
    expect(bodies).toHaveLength(0)
  })

  it("hangUpCall on an idle call sends hangup TwiML", async () => {
    store.findActiveCallId.mockResolvedValue("CA1")
    store.deliver.mockResolvedValue("play")
    const bodies: URLSearchParams[] = []
    server.use(
      http.post(CALL_URL, async ({ request }) => {
        bodies.push(new URLSearchParams(await request.text()))
        return HttpResponse.json({})
      }),
    )

    await hangUpCall({ ctx: makeCtx(), data: { contact } })

    expect(bodies).toHaveLength(1)
    expect(bodies[0]?.get("Twiml")).toContain("<Hangup/>")
  })

  it("hangUpCall speaks text still held for a question before hanging up", async () => {
    store.findActiveCallId.mockResolvedValue("CA1")
    store.deliverItem.mockResolvedValueOnce({
      outcome: "play",
      played: [
        { kind: "say", text: "Enter your number.", digitMap: {}, held: true },
        { kind: "hangup" },
      ],
    } as never)
    const bodies: URLSearchParams[] = []
    server.use(
      http.post(CALL_URL, async ({ request }) => {
        bodies.push(new URLSearchParams(await request.text()))
        return HttpResponse.json({})
      }),
    )

    await hangUpCall({ ctx: makeCtx(), data: { contact } })

    expect(bodies[0]?.get("Twiml")).toMatch(HELD_THEN_HANGUP)
  })

  it("hangUpCall without a live call returns silently", async () => {
    store.findActiveCallId.mockResolvedValue(null)
    await expect(
      hangUpCall({ ctx: makeCtx(), data: { contact } }),
    ).resolves.toBeUndefined()
    expect(store.deliver).not.toHaveBeenCalled()
  })
})

describe("voice hangUpCall (audiocodes)", () => {
  it("idle: pushes [hangup] with a playbackId and no Twilio call", async () => {
    store.findActiveCallId.mockResolvedValue("call-1")
    store.deliver.mockResolvedValue("play")

    await hangUpCall({ ctx: makeAudioCodesCtx(), data: { contact } })

    expect(store.deliverItem).toHaveBeenCalledWith(
      "call-1",
      { kind: "hangup" },
      null,
      expect.any(Number),
      { playbackId: expect.any(String) },
    )
    expect(link.push).toHaveBeenCalledWith("call-1", [
      { type: "event", name: "hangup" },
    ])
  })

  it("idle: speaks played text before the hangup", async () => {
    store.findActiveCallId.mockResolvedValue("call-1")
    store.deliverItem.mockResolvedValueOnce({
      outcome: "play",
      played: [{ kind: "say", text: "Bye", digitMap: {} }, { kind: "hangup" }],
    } as never)

    await hangUpCall({ ctx: makeAudioCodesCtx(), data: { contact } })

    expect(link.push).toHaveBeenCalledWith("call-1", [
      { type: "message", id: expect.any(String), text: "Bye" },
      { type: "event", name: "hangup" },
    ])
  })

  it("a failed push puts the hangup back at the front without rethrowing", async () => {
    store.findActiveCallId.mockResolvedValue("call-1")
    store.deliver.mockResolvedValue("play")
    link.push.mockRejectedValueOnce(new Error("redis down"))

    await expect(
      hangUpCall({ ctx: makeAudioCodesCtx(), data: { contact } }),
    ).resolves.toBeUndefined()

    expect(store.requeueFront).toHaveBeenCalledWith("call-1", [
      { kind: "hangup" },
    ])
  })

  it("busy: queues the hangup", async () => {
    store.findActiveCallId.mockResolvedValue("call-1")
    store.deliver.mockResolvedValue("queued")

    await hangUpCall({ ctx: makeAudioCodesCtx(), data: { contact } })

    expect(link.push).not.toHaveBeenCalled()
  })
})

describe("voice transferCall", () => {
  const data = { contact, phoneNumber: "+14155552671" }
  const transferItem = { kind: "hangup", transferTo: "+14155552671" }

  it("twilio, idle: speaks held text then dials the number", async () => {
    store.findActiveCallId.mockResolvedValue("CA1")
    store.deliverItem.mockResolvedValueOnce({
      outcome: "play",
      played: [
        { kind: "say", text: "Connecting you.", digitMap: {} },
        transferItem,
      ],
    } as never)
    const bodies: URLSearchParams[] = []
    server.use(
      http.post(CALL_URL, async ({ request }) => {
        bodies.push(new URLSearchParams(await request.text()))
        return HttpResponse.json({})
      }),
    )

    await transferCall({ ctx: makeCtx(), data })

    expect(store.deliverItem).toHaveBeenCalledWith("CA1", transferItem, null)
    const twiml = bodies[0]?.get("Twiml") ?? ""
    expect(twiml).toContain("Connecting you.</Say>")
    expect(twiml).toContain("<Dial><Number>+14155552671</Number></Dial>")
    expect(twiml).not.toContain("<Hangup/>")
  })

  it("twilio, busy: queues the transfer behind playback", async () => {
    store.findActiveCallId.mockResolvedValue("CA1")
    store.deliver.mockResolvedValue("queued")

    await transferCall({ ctx: makeCtx(), data })

    expect(store.deliver).toHaveBeenCalledWith("CA1", transferItem, null)
  })

  it("audiocodes, idle: pushes a transfer event to tel:", async () => {
    store.findActiveCallId.mockResolvedValue("call-1")
    store.deliver.mockResolvedValue("play")

    await transferCall({ ctx: makeAudioCodesCtx(), data })

    expect(link.push).toHaveBeenCalledWith("call-1", [
      {
        type: "event",
        name: "transfer",
        activityParams: { transferTarget: "tel:+14155552671" },
      },
    ])
  })

  it("without a live call returns silently", async () => {
    store.findActiveCallId.mockResolvedValue(null)
    await transferCall({ ctx: makeCtx(), data })
    expect(store.deliver).not.toHaveBeenCalled()
  })
})
