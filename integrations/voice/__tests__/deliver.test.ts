import { isVoiceCallEndedError } from "@chatbotx.io/sdk"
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
const decryptText = vi.hoisted(() => vi.fn(async () => "token"))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { decryptText },
}))

import {
  deliver,
  sendFlowStep,
  sendMessage,
} from "../src/handlers/message/deliver"
import { speakTwiml } from "../src/twilio/twiml"

const CALL_URL = "https://api.twilio.com/2010-04-01/Accounts/AC1/Calls/CA1.json"

const captureCalls = () => {
  const bodies: URLSearchParams[] = []
  server.use(
    http.post(CALL_URL, async ({ request }) => {
      bodies.push(new URLSearchParams(await request.text()))
      return HttpResponse.json({})
    }),
  )
  return bodies
}

const message = {
  id: "msg-1",
  workspaceId: "ws-1",
  conversationId: "conv-1",
  contentType: "text",
  text: "Hello caller",
  messageType: "outgoing",
} as never

beforeEach(() => {
  decryptText.mockReset()
  decryptText.mockResolvedValue("token")
  Object.assign(store, makeStore())
  Object.assign(link, makeLink())
  store.findActiveCallId.mockResolvedValue("CA1")
})

describe("voice deliver", () => {
  it("deliver: idle call → one calls.update with speakTwiml containing the text", async () => {
    store.deliver.mockResolvedValue("play")
    const bodies = captureCalls()

    const r = await sendMessage({
      ctx: makeCtx(),
      data: { contact, message },
    })

    expect(bodies).toHaveLength(1)
    const twiml = bodies[0]?.get("Twiml") ?? ""
    expect(twiml).toContain("Hello caller")
    expect(twiml).toContain(
      "https://app.test/integrations/voice/twilio/inbox-1/gather",
    )
    expect(twiml).toContain(
      "https://app.test/integrations/voice/twilio/inbox-1/next",
    )
    expect(store.markInterrupted).toHaveBeenCalledWith(
      "CA1",
      expect.any(Number),
    )
    expect(store.deliver).toHaveBeenCalledWith(
      "CA1",
      { kind: "say", text: "Hello caller", digitMap: {} },
      "conv-1",
    )
    expect(r).toEqual({ messageIds: ["CA1:msg-1"], sentCount: 1 })
  })

  it("deliver: a 9000-char text stays under Twilio's 4000-char TwiML cap; the rest is queued", async () => {
    store.deliver.mockResolvedValueOnce("play").mockResolvedValue("queued")
    const bodies = captureCalls()
    const sentence = "This is a fairly long sentence spoken to the caller. "
    const text = sentence.repeat(Math.ceil(9000 / sentence.length)).trim()
    expect(text.length).toBeGreaterThanOrEqual(9000)
    const quickReplies = [
      {
        id: "b1",
        label: "Yes",
        buttonType: "postback" as const,
        postback: "P1",
      },
    ]

    await deliver(makeCtx(), {
      contact,
      conversationId: "conv-1",
      messageId: "m1",
      texts: [text],
      quickReplies,
    })

    expect(bodies).toHaveLength(1)
    const twiml = bodies[0]?.get("Twiml") ?? ""
    expect(twiml.length).toBeLessThanOrEqual(4000)
    const items = store.deliver.mock.calls.map(
      (call) => call[1] as { text: string; digitMap: Record<string, string> },
    )
    expect(items.length).toBeGreaterThan(2)
    expect(twiml).toContain(items[0]?.text)
    // Nothing is lost, sentences stay whole, and the menu follows the last part.
    expect(items.map((i) => i.text).join(" ")).toBe(text)
    for (const item of items) {
      expect(item.text.endsWith(".")).toBe(true)
    }
    expect(
      items.slice(0, -1).every((i) => Object.keys(i.digitMap).length === 0),
    ).toBe(true)
    expect(items.at(-1)?.digitMap).toEqual({ "1": "P1" })
  })

  it("deliver: a later part that finds the call idle is put on the line", async () => {
    store.deliver.mockResolvedValueOnce("queued").mockResolvedValue("play")
    const bodies = captureCalls()
    const sentence = "Another long sentence for the caller to hear now. "
    const text = sentence.repeat(Math.ceil(5000 / sentence.length)).trim()

    await deliver(makeCtx(), {
      contact,
      conversationId: "conv-1",
      messageId: "m2",
      texts: [text],
    })

    const second = store.deliver.mock.calls[1]?.[1] as { text: string }
    expect(bodies.length).toBeGreaterThan(0)
    expect(bodies[0]?.get("Twiml")).toContain(second.text)
  })

  it("sendFlowStep: a pending question's prompt is spoken in keypad-answer mode", async () => {
    store.deliver.mockResolvedValue("play")
    const bodies = captureCalls()
    const step = {
      id: "s1",
      stepType: "sendText",
      text: "What is your number?",
      buttons: [],
    } as never

    await sendFlowStep({
      ctx: makeCtx(),
      data: {
        contact,
        flowId: "flow-1",
        step,
        awaitingStepAnswer: true,
        stepQuestion: true,
      },
    })
    const answer = bodies[0]?.get("Twiml") ?? ""
    expect(answer).not.toContain("numDigits")
    expect(answer).toContain('finishOnKey="#"')
    expect(store.deliver.mock.calls[0]?.[1]).toMatchObject({
      kind: "say",
      keypadAnswer: true,
    })

    await sendFlowStep({
      ctx: makeCtx(),
      data: { contact, flowId: "flow-1", step },
    })
    expect(bodies[1]?.get("Twiml")).toContain('numDigits="1"')
    expect(store.deliver.mock.calls[1]?.[1]).not.toHaveProperty("keypadAnswer")
  })

  it("deliver: a split question prompt listens for the answer after its last part only", async () => {
    store.deliver.mockResolvedValueOnce("play").mockResolvedValue("queued")
    const bodies = captureCalls()
    const sentence = "Please listen to this long question very carefully now. "
    const text = sentence.repeat(Math.ceil(9000 / sentence.length)).trim()

    await deliver(makeCtx(), {
      contact,
      conversationId: "conv-1",
      messageId: "m3",
      texts: [text],
      awaitingStepAnswer: true,
      stepQuestion: true,
    })

    const items = store.deliver.mock.calls.map(
      (call) => call[1] as { keypadAnswer?: boolean; pendingAnswer?: boolean },
    )
    expect(items.length).toBeGreaterThan(2)
    expect(items.at(-1)?.keypadAnswer).toBe(true)
    for (const item of items.slice(0, -1)) {
      expect(item).not.toHaveProperty("keypadAnswer")
      expect(item.pendingAnswer).toBe(true)
    }
    // Earlier parts go on the line in pending mode (speech, whole keys, 1 s
    // gap), under the cap.
    const first = bodies[0]?.get("Twiml") ?? ""
    expect(first).not.toContain("numDigits")
    expect(first).toContain('input="dtmf speech"')
    expect(first).toContain('timeout="1"')
    expect(first.length).toBeLessThanOrEqual(4000)
  })

  it("sendFlowStep: text spoken while a question is pending (carrier, retry) uses pending mode", async () => {
    store.deliver.mockResolvedValue("play")
    const bodies = captureCalls()
    const step = {
      id: "s1",
      stepType: "sendText",
      text: "Enter your number then press hash, or press 1 to skip.",
      buttons: [],
    } as never
    const skip = {
      id: "skip",
      label: "Skip",
      buttonType: "postback" as const,
      postback: "SKIP",
    }

    await sendFlowStep({
      ctx: makeCtx(),
      data: {
        contact,
        flowId: "flow-1",
        step,
        quickReplies: [skip],
        awaitingStepAnswer: true,
      },
    })

    const twiml = bodies[0]?.get("Twiml") ?? ""
    expect(twiml).toContain('input="dtmf speech"')
    expect(twiml).not.toContain("numDigits")
    expect(twiml).toContain('timeout="1"')
    expect(store.deliver.mock.calls[0]?.[1]).toMatchObject({
      pendingAnswer: true,
      digitMap: { "1": "SKIP" },
    })
    expect(store.deliver.mock.calls[0]?.[1]).not.toHaveProperty("keypadAnswer")
  })

  describe("pre-question text is held and spoken with its question", () => {
    const instructionStep = {
      id: "s1",
      stepType: "sendText",
      text: "Enter your number then press hash, or press 1 to skip.",
      buttons: [],
    } as never
    const questionStep = {
      id: "s2",
      stepType: "sendText",
      text: "What is your number?",
      buttons: [],
    } as never
    const skip = {
      id: "skip",
      label: "Skip",
      buttonType: "postback" as const,
      postback: "SKIP",
    }

    it("held instruction + question: one calls.update with both Says in one ?m=a Gather", async () => {
      const bodies = captureCalls()
      let held: unknown = null
      store.deliverItem.mockImplementation((_callId, item) => {
        const it = item as { held?: boolean }
        if (it.held) {
          held = item
          return Promise.resolve({ outcome: "held", heldSince: 1 } as never)
        }
        return Promise.resolve({
          outcome: "play",
          played: [held, item],
        } as never)
      })

      await sendFlowStep({
        ctx: makeCtx(),
        data: {
          contact,
          flowId: "flow-1",
          step: instructionStep,
          quickReplies: [skip],
          awaitingStepAnswer: true,
          precedesStepQuestion: true,
        },
      })
      // Nothing is spoken for the held instruction alone.
      expect(bodies).toHaveLength(0)
      expect(held).toMatchObject({
        held: true,
        promptPart: true,
        pendingAnswer: true,
        digitMap: { "1": "SKIP" },
      })

      await sendFlowStep({
        ctx: makeCtx(),
        data: {
          contact,
          flowId: "flow-1",
          step: questionStep,
          awaitingStepAnswer: true,
          stepQuestion: true,
        },
      })
      expect(bodies).toHaveLength(1)
      const twiml = bodies[0]?.get("Twiml") ?? ""
      expect(twiml.match(/<Gather /g)).toHaveLength(1)
      expect(twiml).toContain("Enter your number then press hash")
      expect(twiml).toContain("What is your number?")
      expect(twiml).toContain("gather?m=a")
      expect(twiml).toContain('input="dtmf speech"')
      expect(twiml).not.toContain("numDigits")
    })

    it("question never arrives: the held text is spoken once after the cap, without delaying the send", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout"] })
      try {
        const bodies = captureCalls()
        store.deliverItem.mockImplementation(
          async (_c, _i, _conv, now) =>
            ({ outcome: "held", heldSince: now }) as never,
        )
        store.flushHeld
          .mockResolvedValueOnce({
            outcome: "play",
            played: [
              {
                kind: "say",
                text: "Your name",
                digitMap: {},
                pendingAnswer: true,
                held: true,
              },
            ],
          } as never)
          .mockResolvedValue({ outcome: "none" })

        const r = await sendFlowStep({
          ctx: makeCtx(),
          data: {
            contact,
            flowId: "flow-1",
            step: {
              ...(instructionStep as object),
              text: "Your name",
            } as never,
            awaitingStepAnswer: true,
            precedesStepQuestion: true,
          },
        })
        // The send (and so the chat job) completes at once.
        expect(r.sentCount).toBe(1)
        expect(bodies).toHaveLength(0)

        await vi.advanceTimersByTimeAsync(1999)
        expect(store.flushHeld).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        await vi.waitFor(() => expect(bodies).toHaveLength(1))
        expect(store.flushHeld).toHaveBeenCalledTimes(1)
        const twiml = bodies[0]?.get("Twiml") ?? ""
        expect(twiml).toContain("Your name")
        expect(twiml).toContain("gather?m=p")
      } finally {
        vi.useRealTimers()
      }
    })

    it("a merged batch over Twilio's 4000-char cap plays what fits; the rest goes back to the queue front", async () => {
      const bodies = captureCalls()
      const urls = {
        gatherUrl: "https://app.test/integrations/voice/twilio/inbox-1/gather",
        nextUrl: "https://app.test/integrations/voice/twilio/inbox-1/next",
      }
      // A held text that fits one update alone, but not with the question.
      let long = ""
      while (
        speakTwiml({ texts: [`${long}x`, "What is your number?"], ...urls })
          .length <= 4000
      ) {
        long += "x"
      }
      long += "x"
      const items = [
        {
          kind: "say",
          text: long,
          digitMap: {},
          held: true,
          pendingAnswer: true,
        },
        {
          kind: "say",
          text: "What is your number?",
          digitMap: {},
          keypadAnswer: true,
        },
      ]
      store.deliverItem.mockResolvedValueOnce({
        outcome: "play",
        played: [items[0], items[1]],
      } as never)

      await sendFlowStep({
        ctx: makeCtx(),
        data: {
          contact,
          flowId: "flow-1",
          step: questionStep,
          awaitingStepAnswer: true,
          stepQuestion: true,
        },
      })

      const twiml = bodies[0]?.get("Twiml") ?? ""
      expect(twiml.length).toBeLessThanOrEqual(4000)
      expect(twiml).not.toContain("What is your number?")
      expect(store.requeueFront).toHaveBeenCalledWith("CA1", [items[1]])
    })
  })

  it("deliver: playing call → queued, no Twilio request", async () => {
    store.deliver.mockResolvedValue("queued")
    const bodies = captureCalls()

    const r = await sendMessage({ ctx: makeCtx(), data: { contact, message } })

    expect(bodies).toHaveLength(0)
    expect(store.markInterrupted).not.toHaveBeenCalled()
    expect(r.sentCount).toBe(1)
  })

  it("deliver: 10 quick replies → digitMap has keys 1..9 only", async () => {
    store.deliver.mockResolvedValue("queued")
    const quickReplies = Array.from({ length: 10 }, (_, i) => ({
      id: `b${i}`,
      label: `Option ${i}`,
      buttonType: "postback" as const,
      postback: `P${i}`,
    }))

    await deliver(makeCtx(), {
      contact,
      conversationId: null,
      messageId: "m1",
      texts: ["Choose"],
      quickReplies,
    })

    const item = store.deliver.mock.calls[0]?.[1] as {
      digitMap: Record<string, string>
    }
    expect(Object.keys(item.digitMap)).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
    ])
    expect(item.digitMap["1"]).toBe("P0")
    expect(item.digitMap["9"]).toBe("P8")
  })

  it("21220 on update ends session and throws VoiceCallEndedError", async () => {
    store.deliver.mockResolvedValue("play")
    server.use(
      http.post(CALL_URL, () =>
        HttpResponse.json(
          { code: 21_220, message: "Call is not in-progress" },
          { status: 400 },
        ),
      ),
    )

    const err = await sendMessage({
      ctx: makeCtx(),
      data: { contact, message },
    }).catch((e: unknown) => e)

    expect(isVoiceCallEndedError(err)).toBe(true)
    expect(store.end).toHaveBeenCalledWith("CA1")
  })

  it("no active call throws VoiceCallEndedError without touching the store", async () => {
    store.findActiveCallId.mockResolvedValue(null)
    const err = await sendMessage({
      ctx: makeCtx(),
      data: { contact, message },
    }).catch((e: unknown) => e)
    expect(isVoiceCallEndedError(err)).toBe(true)
    expect(store.deliver).not.toHaveBeenCalled()
  })

  it("sendFlowStep with sendImage returns sentCount 0 and speaks nothing", async () => {
    const bodies = captureCalls()
    const r = await sendFlowStep({
      ctx: makeCtx(),
      data: {
        contact,
        flowId: "flow-1",
        step: { id: "s1", stepType: "sendImage" } as never,
      },
    })
    expect(r).toEqual({ messageIds: [], sentCount: 0 })
    expect(store.deliver).not.toHaveBeenCalled()
    expect(bodies).toHaveLength(0)
  })

  it("deliver: TwiML URLs use auth.webhookBaseUrl over the platform appUrl", async () => {
    store.deliver.mockResolvedValue("play")
    const bodies = captureCalls()
    const ctx = makeCtx() as { auth: Record<string, unknown> }
    ctx.auth.webhookBaseUrl = "https://hooks.test/"

    await sendMessage({ ctx: ctx as never, data: { contact, message } })

    const twiml = bodies[0]?.get("Twiml") ?? ""
    expect(twiml).toContain(
      "https://hooks.test/integrations/voice/twilio/inbox-1/gather",
    )
    expect(twiml).toContain(
      "https://hooks.test/integrations/voice/twilio/inbox-1/next",
    )
    expect(twiml).not.toContain("https://app.test")
  })

  it("deliver: a credential decrypt error never touches the session", async () => {
    decryptText.mockRejectedValue(new Error("bad key"))

    await expect(
      sendMessage({ ctx: makeCtx(), data: { contact, message } }),
    ).rejects.toThrow("bad key")
    expect(store.deliver).not.toHaveBeenCalled()
  })

  it("sendFlowStep sendText with whitespace-only text speaks nothing", async () => {
    const bodies = captureCalls()
    const r = await sendFlowStep({
      ctx: makeCtx(),
      data: {
        contact,
        flowId: "flow-1",
        step: { id: "s1", stepType: "sendText", text: "   " } as never,
      },
    })
    expect(r).toEqual({ messageIds: [], sentCount: 0 })
    expect(store.deliver).not.toHaveBeenCalled()
    expect(bodies).toHaveLength(0)
  })
})

describe("voice deliver (audiocodes)", () => {
  const send = (extra: Record<string, unknown> = {}, text = "Hello caller") =>
    deliver(makeAudioCodesCtx(), {
      contact,
      conversationId: "conv-1",
      messageId: "msg-1",
      texts: [text],
      ...extra,
    })

  it("idle call: pushes one message frame and stamps the playbackId", async () => {
    store.deliver.mockResolvedValue("play")

    const r = await send()

    const opts = store.deliverItem.mock.calls[0]?.[4] as { playbackId: string }
    expect(opts.playbackId).toEqual(expect.any(String))
    expect(link.push).toHaveBeenCalledTimes(1)
    expect(link.push).toHaveBeenCalledWith("CA1", [
      { type: "message", id: opts.playbackId, text: "Hello caller" },
    ])
    expect(r).toEqual({ messageIds: ["CA1:msg-1"], sentCount: 1 })
  })

  it("busy call: queues and pushes nothing", async () => {
    store.deliver.mockResolvedValue("queued")
    await send()
    expect(link.push).not.toHaveBeenCalled()
  })

  it("precedesStepQuestion text is not held on audiocodes", async () => {
    store.deliver.mockResolvedValue("play")

    await send({ awaitingStepAnswer: true, precedesStepQuestion: true })

    const item = store.deliverItem.mock.calls[0]?.[1] as Record<string, unknown>
    expect(item).not.toHaveProperty("held")
    expect(item).toMatchObject({ pendingAnswer: true, promptPart: true })
    expect(link.push).toHaveBeenCalled()
  })

  it("awaitingStepAnswer turns collect on once", async () => {
    store.deliver.mockResolvedValue("play")
    store.setDtmfCollect
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)

    await send({ awaitingStepAnswer: true })
    expect(link.push).toHaveBeenCalledTimes(2)
    expect(link.push.mock.calls[0]?.[1]).toEqual([
      {
        type: "event",
        name: "config",
        sessionParams: {
          dtmfCollect: true,
          dtmfCollectSubmitDigit: "",
          dtmfCollectInterDigitTimeoutMS: 3000,
          dtmfCollectMaxDigits: 30,
        },
      },
    ])
    expect(link.push.mock.calls[1]?.[1]?.[0]).toMatchObject({ type: "message" })

    await send({ awaitingStepAnswer: true })
    expect(link.push).toHaveBeenCalledTimes(3)
    expect(link.push.mock.calls[2]?.[1]?.[0]).toMatchObject({ type: "message" })
  })

  it("no active call throws VoiceCallEndedError", async () => {
    store.findActiveCallId.mockResolvedValue(null)
    await expect(send()).rejects.toSatisfy(isVoiceCallEndedError)
  })

  it("a missing call throws VoiceCallEndedError", async () => {
    store.deliver.mockResolvedValue("missing")
    await expect(send()).rejects.toSatisfy(isVoiceCallEndedError)
  })

  it("a failed collect config push rolls the collect flag back", async () => {
    store.deliver.mockResolvedValue("play")
    link.push.mockRejectedValueOnce(new Error("redis down"))

    await expect(send({ awaitingStepAnswer: true })).rejects.toThrow(
      "redis down",
    )

    expect(store.setDtmfCollect).toHaveBeenNthCalledWith(1, "CA1", true)
    expect(store.setDtmfCollect).toHaveBeenNthCalledWith(2, "CA1", false)
    expect(store.deliverItem).not.toHaveBeenCalled()
  })

  it("a failed push puts the played items back at the front and reports the send done", async () => {
    // The batch is safe in the queue (the next noUserInput resume speaks it):
    // rethrowing would retry the send and queue the same text a second time.
    store.deliver.mockResolvedValue("play")
    link.push.mockRejectedValueOnce(new Error("redis down"))

    await expect(send()).resolves.toMatchObject({ sentCount: 1 })

    expect(store.requeueFront).toHaveBeenCalledWith("CA1", [
      { kind: "say", text: "Hello caller", digitMap: {} },
    ])
  })

  it("a failed push whose requeue also fails rethrows the push error", async () => {
    store.deliver.mockResolvedValue("play")
    link.push.mockRejectedValueOnce(new Error("redis down"))
    store.requeueFront.mockRejectedValueOnce(new Error("still down"))

    await expect(send()).rejects.toThrow("redis down")
  })

  it("a long text is not split", async () => {
    store.deliver.mockResolvedValue("play")
    const text = "This is a long sentence. ".repeat(600).trim()

    await send({}, text)

    expect(store.deliverItem).toHaveBeenCalledTimes(1)
    expect(link.push.mock.calls[0]?.[1]?.[0]).toMatchObject({ text })
  })
})
