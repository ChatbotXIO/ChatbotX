import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { contact, makeCtx, makeStore } from "./helpers"

const store = vi.hoisted(() => ({}) as ReturnType<typeof makeStore>)
vi.mock("@chatbotx.io/redis", () => ({
  VOICE_HOLD_CAP_MS: 2000,
  voiceCallSessionStore: store,
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { decryptText: vi.fn(async () => "token") },
}))

import { hangUpCall } from "../src/handlers/conversation/hang-up"

const CALL_URL = "https://api.twilio.com/2010-04-01/Accounts/AC1/Calls/CA1.json"
const HELD_THEN_HANGUP = /<Say[^>]*>Enter your number\.<\/Say><Hangup\/>/

beforeEach(() => {
  Object.assign(store, makeStore())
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
