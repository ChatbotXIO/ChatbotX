/**
 * Cross-seam: Twilio webhook → worker call start → flow-step delivery →
 * webhook listen rules, over one real Redis call session. The session is
 * never seeded with a conversation: the worker's call-start handler must bind
 * it, or a pending Get User Data question is invisible to the webhook.
 *
 * Needs a real Redis (`REDIS_URL=redis://localhost:6379`); it skips itself
 * against the test preset's non-routable sentinel.
 */
import { randomUUID } from "node:crypto"
import Redis from "ioredis"
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"

const realRedisUrl = (): string | null => {
  const url = process.env.REDIS_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}
const redisUrl = realRedisUrl()

const { redisClient, mockReceiveMessage, mockIntegrationQueueAdd, question } =
  vi.hoisted(() => ({
    redisClient: { current: null as Redis | null },
    mockReceiveMessage: vi.fn(),
    mockIntegrationQueueAdd: vi.fn(),
    /**
     * The conversation's Get User Data challenge, for the tests that follow
     * it across calls (askedAt in ms; null when none is pending). Settled
     * like `conversationService.settleStepChallengeStartedBefore`.
     */
    question: {
      current: null as { askedAt: number } | null,
      settle(before: number) {
        if (this.current && this.current.askedAt <= before) {
          this.current = null
        }
      },
    },
  }))

vi.mock("@chatbotx.io/redis", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/redis")>()
  return {
    ...actual,
    voiceCallSessionStore: actual.voiceCallSessionStoreFactory(() => {
      if (!redisClient.current) {
        return Promise.reject(new Error("Redis client not initialised"))
      }
      return Promise.resolve(redisClient.current)
    }),
  }
})

vi.mock("@chatbotx.io/encryption", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/encryption")>()),
  encryptUtils: { decryptText: vi.fn(async () => "token") },
}))

vi.mock("../src/integration/handlers/received-message", () => ({
  receiveMessage: mockReceiveMessage,
}))

vi.mock("@chatbotx.io/business", () => ({
  workspaceService: {
    findById: vi.fn(async () => ({ id: "ws-1", defaultReply: "flow-1" })),
    isActiveNow: vi.fn(() => true),
  },
  flowService: {
    findBy: vi.fn(async () => ({
      id: "flow-1",
      active: true,
      currentVersionId: "v-1",
    })),
  },
  defaultReplyThrottleService: { tryAcquire: vi.fn(), release: vi.fn() },
  contactInboxService: { findByIdForWorkspace: vi.fn() },
  conversationService: {
    settleStepChallengeStartedBefore: vi.fn((p: { before: Date }) => {
      question.settle(p.before.getTime())
      return Promise.resolve(true)
    }),
  },
}))

vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  integrationQueue: { add: mockIntegrationQueueAdd },
}))

vi.mock("@chatbotx.io/events/context", () => ({
  webhookChannelOrigin: () => "webhook-origin",
}))

vi.mock("../src/services/integrations", () => ({
  resolveIntegrationContextFromContactInbox: vi.fn(),
}))

vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

const { handleTwilioWebhook, integration } = await import(
  "@chatbotx.io/integration-voice"
)
const { voiceCallSessionStore } = await import("@chatbotx.io/redis")
const { processVoiceCallStarted } = await import(
  "../src/integration/handlers/voice-call-started"
)

type Action = "voice" | "gather" | "next" | "silence" | "status"

const BASE = "https://hooks.test"
const INBOX_ID = `inbox-${randomUUID()}`
const CONVERSATION_ID = "conv-1"
const SKIP_POSTBACK = "SKIP_GET_USER_DATA"
const NUM_DIGITS_ONE = /numDigits="1"/

describe.skipIf(!redisUrl)(
  "voice call: worker binds the conversation the webhook reads",
  () => {
    const calls: string[] = []
    let callId = ""
    let caller = ""
    const twilioBodies: URLSearchParams[] = []
    const webhookQueue = { add: vi.fn(async () => undefined) }
    // Only the conversation the call start was stored in has a question.
    const loadPendingChallenge = vi.fn(
      async (conversationId: string) => conversationId === CONVERSATION_ID,
    )

    const webhook = (
      action: Action,
      now: number,
      params: Record<string, string> = {},
    ) =>
      handleTwilioWebhook({
        action,
        params: {
          CallSid: callId,
          From: caller,
          To: "+15550002222",
          ...params,
        },
        config: {
          inboxId: INBOX_ID,
          workspaceId: "ws-1",
          baseUrl: BASE,
          verifySignature: () => true,
        },
        queue: webhookQueue as never,
        now,
        loadPendingChallenge,
      })

    const ctx = {
      storagePrefix: "ws-1",
      auth: {
        authType: "custom",
        provider: "twilio",
        accountSid: "AC1",
        authTokenEncrypted: JSON.stringify({ ciphertext: "x" }),
        webhookBaseUrl: BASE,
      },
      integrationDetail: { id: "int-1", inboxId: INBOX_ID },
      platform: {
        appUrl: BASE,
        publicRealtimeUrl: "",
        storageUrl: "",
        publishGuestRealtimeEvent: async () => undefined,
      },
    } as never

    /** A flow Send Text step as the flow engine hands it to the channel. */
    const sendText = (
      text: string,
      quickReplies: unknown[],
      hints: {
        awaitingStepAnswer?: boolean
        stepQuestion?: boolean
        precedesStepQuestion?: boolean
      } = {},
    ) =>
      integration.runChannelHandler("message", "sendFlowStep", {
        ctx,
        data: {
          contact: { id: "ci-1", sourceId: caller },
          flowId: "flow-1",
          step: { id: "s1", stepType: "sendText", text },
          quickReplies,
          ...hints,
        } as never,
      })

    /**
     * The instruction text before the question in the same node, as the
     * worker hands it over (`precedesStepQuestion` → `awaitingStepAnswer`).
     */
    const sendInstruction = () =>
      sendText(
        "Enter your number then press hash, or press 1 to skip.",
        [skipReply],
        { awaitingStepAnswer: true, precedesStepQuestion: true },
      )

    /**
     * The Get User Data question as the flow engine hands it to the channel:
     * its challenge is already written, so the send is flagged.
     */
    const askQuestion = (quickReplies: unknown[]) =>
      sendText(
        "What is your order number? Type it and press hash.",
        quickReplies,
        { awaitingStepAnswer: true, stepQuestion: true },
      )

    const skipReply = {
      id: "skip",
      label: "Skip",
      buttonType: "postback",
      postback: SKIP_POSTBACK,
    }

    /** Twilio calls /voice; the worker then runs the enqueued call start. */
    const startCall = async (
      now: number,
      opts: { sameCaller?: boolean } = {},
    ) => {
      callId = `CA${randomUUID().replaceAll("-", "")}`
      if (!opts.sameCaller) {
        caller = `+1555${Math.floor(Math.random() * 1e7)
          .toString()
          .padStart(7, "0")}`
      }
      calls.push(callId)
      await webhook("voice", now)
      const started = webhookQueue.add.mock.calls.at(-1) as unknown as [
        string,
        { data: Parameters<typeof processVoiceCallStarted>[0] },
      ]
      expect(started[0]).toBe("voiceCallStarted")
      expect((await voiceCallSessionStore.get(callId))?.conversationId).toBe(
        null,
      )
      mockReceiveMessage.mockResolvedValue({
        message: {
          id: "msg-1",
          contactInboxId: "ci-1",
          conversationId: CONVERSATION_ID,
          workspaceId: "ws-1",
          createdAt: new Date(),
          text: "Incoming call",
        },
        conversation: {
          id: CONVERSATION_ID,
          workspaceId: "ws-1",
          contactId: "c-1",
        },
      })
      await processVoiceCallStarted(started[1].data)
    }

    beforeEach(() => {
      redisClient.current ??= new Redis(redisUrl as string)
      twilioBodies.length = 0
      webhookQueue.add.mockClear()
      loadPendingChallenge.mockClear()
      mockIntegrationQueueAdd.mockResolvedValue(undefined)
      vi.stubGlobal(
        "fetch",
        vi.fn((_url: string, init?: RequestInit) => {
          twilioBodies.push(new URLSearchParams(String(init?.body ?? "")))
          return Promise.resolve(new Response("{}", { status: 200 }))
        }),
      )
    })

    afterAll(async () => {
      for (const id of calls) {
        await voiceCallSessionStore.end(id)
      }
      await redisClient.current?.quit()
    })

    test("a pending question with a Skip reply keeps listening for keyed answers", async () => {
      const t0 = Date.now()
      await startCall(t0)
      expect((await voiceCallSessionStore.get(callId))?.conversationId).toBe(
        CONVERSATION_ID,
      )
      expect(mockIntegrationQueueAdd).toHaveBeenCalledWith(
        "sendFlow",
        expect.anything(),
        { jobId: `voice-call-started-${callId}` },
      )

      const sent = await askQuestion([
        {
          id: "skip",
          label: "Skip",
          buttonType: "postback",
          postback: SKIP_POSTBACK,
        },
      ])
      expect(sent.sentCount).toBe(1)
      const prompt = twilioBodies.at(-1)?.get("Twiml") ?? ""
      expect(prompt).toContain("order number")
      // Keys typed while the question is spoken are collected until #.
      expect(prompt).not.toMatch(NUM_DIGITS_ONE)
      expect(prompt).toContain('finishOnKey="#"')

      // Playback ends: the question is pending, so keys are collected until #.
      const t1 = Date.now() + 1000
      const afterPlay = await webhook("next", t1)
      expect(afterPlay).toContain("<Gather")
      expect(afterPlay).not.toMatch(NUM_DIGITS_ONE)
      expect(loadPendingChallenge).toHaveBeenCalledWith(CONVERSATION_ID)

      // Twilio's first /silence comes one ~10 s listen block later: the
      // question is asked again, keys still collected until #.
      const reprompt = await webhook("silence", t1 + 10_000)
      expect(reprompt).toContain("order number")
      expect(reprompt).toContain("gather?m=a")
      expect(reprompt).not.toMatch(NUM_DIGITS_ONE)

      const answer = await webhook("gather", t1 + 12_000, {
        Digits: "42",
        FinishedOnKey: "#",
      })
      expect(answer).toContain("<Gather")
      expect(webhookQueue.add).toHaveBeenLastCalledWith("incomingMessage", {
        type: "incomingMessage",
        data: {
          integrationType: "voice",
          integrationIdentifier: INBOX_ID,
          payload: expect.objectContaining({
            kind: "digits",
            callId,
            digits: "42",
            quickReplyPostback: null,
          }),
        },
      })
    })

    test("instruction with a Skip reply + question: one Gather, and pressing 1 selects Skip", async () => {
      await startCall(Date.now())
      const before = twilioBodies.length
      await sendInstruction()
      // Held for its question: nothing is put on the line yet.
      expect(twilioBodies).toHaveLength(before)
      await askQuestion([])
      expect(twilioBodies).toHaveLength(before + 1)
      const merged = twilioBodies.at(-1)?.get("Twiml") ?? ""
      expect(merged.match(/<Gather /g)).toHaveLength(1)
      expect(merged).toContain("Enter your number then press hash")
      expect(merged).toContain("order number")
      expect(merged).toContain("gather?m=a")
      expect(merged).not.toMatch(NUM_DIGITS_ONE)
      expect((await voiceCallSessionStore.get(callId))?.digitMap).toEqual({
        "1": SKIP_POSTBACK,
      })

      await webhook("gather", Date.now(), { Digits: "1", FinishedOnKey: "" })
      expect(webhookQueue.add).toHaveBeenLastCalledWith(
        "incomingMessage",
        expect.objectContaining({
          data: expect.objectContaining({
            payload: expect.objectContaining({
              digits: "1",
              quickReplyPostback: SKIP_POSTBACK,
            }),
          }),
        }),
      )
      expect((await voiceCallSessionStore.get(callId))?.digitMap).toEqual({})
    })

    test("42# typed during the merged instruction + question is one answer", async () => {
      await startCall(Date.now())
      await sendInstruction()
      await askQuestion([])
      await webhook("gather", Date.now(), { Digits: "42", FinishedOnKey: "#" })
      expect(webhookQueue.add).toHaveBeenLastCalledWith(
        "incomingMessage",
        expect.objectContaining({
          data: expect.objectContaining({
            payload: expect.objectContaining({
              digits: "42",
              quickReplyPostback: null,
            }),
          }),
        }),
      )
    })

    test("4, a pause, then 2# in the listen block: the answer is 42; 4 alone is never submitted", async () => {
      await startCall(Date.now())
      await sendInstruction()
      await askQuestion([])

      // "4" then the Gather times out: kept, not an answer.
      await webhook("gather", Date.now(), { Digits: "4", FinishedOnKey: "" })
      expect(webhookQueue.add).not.toHaveBeenCalledWith(
        "incomingMessage",
        expect.anything(),
      )
      expect((await voiceCallSessionStore.get(callId))?.keyBuffer).toBe("4")

      await webhook("gather", Date.now(), { Digits: "2", FinishedOnKey: "#" })
      expect(webhookQueue.add).toHaveBeenLastCalledWith(
        "incomingMessage",
        expect.objectContaining({
          data: expect.objectContaining({
            payload: expect.objectContaining({
              digits: "42",
              quickReplyPostback: null,
            }),
          }),
        }),
      )
      expect((await voiceCallSessionStore.get(callId))?.keyBuffer).toBe("")
    })

    describe("a question left pending by a call never answers the next call (F12)", () => {
      const followQuestion = async () => question.current !== null
      const menuReply = {
        id: "hours",
        label: "Hours",
        buttonType: "postback",
        postback: "MENU_HOURS",
      }

      /** T8: question asked, no input, two re-prompts, the bot hangs up. */
      const t8 = async () => {
        await startCall(Date.now())
        question.current = { askedAt: Date.now() }
        await sendInstruction()
        await askQuestion([])
        let t = Date.now() + 1000
        await webhook("next", t)
        for (let n = 0; n < 2; n += 1) {
          t += 10_000
          expect(await webhook("silence", t)).toContain("gather?m=a")
          t += 6000
          await webhook("next", t)
        }
        expect(await webhook("silence", t + 10_000)).toContain("<Hangup")
        return t + 11_000
      }

      /** The next call from the same caller: main menu, then "5#". */
      const nextCallMenu = async (now: number) => {
        await startCall(now, { sameCaller: true })
        webhookQueue.add.mockClear()
        // The worker gives voice hints only while a question is pending.
        const pending = question.current !== null
        await sendText("Press 1 for opening hours.", [menuReply], {
          awaitingStepAnswer: pending,
        })
        const menu = twilioBodies.at(-1)?.get("Twiml") ?? ""
        const listen = await webhook("next", now + 3000)
        await webhook("gather", now + 4000, { Digits: "5", FinishedOnKey: "#" })
        return { menu, listen }
      }

      beforeEach(() => {
        loadPendingChallenge.mockImplementation(followQuestion)
      })
      afterEach(() => {
        question.current = null
        loadPendingChallenge.mockImplementation(
          async (conversationId: string) => conversationId === CONVERSATION_ID,
        )
      })

      test("42# then an immediate hang up: the end of the call leaves the question for the answer", async () => {
        await startCall(Date.now())
        question.current = { askedAt: Date.now() }
        await sendInstruction()
        await askQuestion([])
        await webhook("gather", Date.now(), {
          Digits: "42",
          FinishedOnKey: "#",
        })
        await webhook("status", Date.now(), { CallStatus: "completed" })
        // The answer job is on its way to the worker, and the question it
        // answers is still pending when the worker routes it.
        expect(webhookQueue.add).toHaveBeenCalledWith(
          "incomingMessage",
          expect.objectContaining({
            data: expect.objectContaining({
              payload: expect.objectContaining({
                digits: "42",
                quickReplyPostback: null,
              }),
            }),
          }),
        )
        expect(question.current).not.toBeNull()
        expect(await voiceCallSessionStore.get(callId)).toBeNull()
      })

      test("the bot's hang up after the re-prompts: the next call's start settles it before its flow runs", async () => {
        const endedAt = await t8()
        await webhook("status", endedAt, { CallStatus: "completed" })
        // The end of the call does not settle it (an answer could be in flight).
        expect(question.current).not.toBeNull()

        const { menu, listen } = await nextCallMenu(endedAt + 60_000)
        expect(question.current).toBeNull()
        expect(menu).toContain("gather?m=q")
        expect(listen).toMatch(NUM_DIGITS_ONE)
        // "5#" at the menu answers nothing.
        expect(webhookQueue.add).not.toHaveBeenCalledWith(
          "incomingMessage",
          expect.anything(),
        )
      })

      test("status callback lost: the next call's start settles it before its flow runs", async () => {
        await t8()
        expect(question.current).not.toBeNull()

        // processVoiceCallStarted (inside startCall) settles questions asked
        // before the new call started.
        const { menu } = await nextCallMenu(Date.now() + 60_000)
        expect(question.current).toBeNull()
        expect(menu).toContain("gather?m=q")
        expect(webhookQueue.add).not.toHaveBeenCalledWith(
          "incomingMessage",
          expect.anything(),
        )
      })
    })

    test("a pending question with no input is asked twice more, then the call hangs up", async () => {
      const t0 = Date.now()
      await startCall(t0)
      await sendInstruction()
      await askQuestion([])

      let t = Date.now() + 1000
      await webhook("next", t)
      for (let n = 0; n < 2; n += 1) {
        t += 10_000
        const reprompt = await webhook("silence", t)
        expect(reprompt).toContain("Enter your number then press hash")
        expect(reprompt).toContain("order number")
        expect(reprompt).toContain("gather?m=a")
        t += 6000
        await webhook("next", t)
      }
      expect(await webhook("silence", t + 10_000)).toContain("<Hangup")
      expect(webhookQueue.add).not.toHaveBeenCalledWith(
        "incomingMessage",
        expect.anything(),
      )
    })
  },
)
