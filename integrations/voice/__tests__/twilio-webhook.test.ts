import { beforeEach, describe, expect, it, vi } from "vitest"

type Item =
  | {
      kind: "say"
      text: string
      digitMap: Record<string, string>
      keypadAnswer?: boolean
      pendingAnswer?: boolean
      held?: boolean
      promptPart?: boolean
    }
  | { kind: "hangup"; transferTo?: string }

type Session = {
  provider: "twilio"
  callId: string
  workspaceId: string
  inboxId: string
  contactSourceId: string
  conversationId: string | null
  playing: boolean
  queue: Item[]
  digitMap: Record<string, string>
  startedAt: number
  lastOutgoingAt: number
  lastInterruptAt: number
  pendingSince: number | null
  hangingUp: boolean
  transferTo: string | null
  keyBuffer: string
  expectingAnswer: boolean
  heldAnswer: string | null
  held: Item[]
  heldSince: number | null
  prompt: string[] | null
  reprompts: number
}

/** In-memory stand-in mirroring the Lua store's semantics. */
const makeFakeStore = () => {
  const sessions = new Map<string, Session>()

  const create = (s: Pick<Session, "callId" | "workspaceId" | "inboxId">) => {
    if (sessions.has(s.callId)) {
      return "exists" as const
    }
    sessions.set(s.callId, {
      provider: "twilio",
      contactSourceId: "",
      conversationId: null,
      playing: false,
      queue: [],
      digitMap: {},
      startedAt: 0,
      lastOutgoingAt: 0,
      lastInterruptAt: 0,
      pendingSince: null,
      hangingUp: false,
      transferTo: null,
      keyBuffer: "",
      expectingAnswer: false,
      heldAnswer: null,
      held: [],
      heldSince: null,
      prompt: null,
      reprompts: 0,
      ...(s as Partial<Session>),
    } as Session)
    return "created" as const
  }

  const takeNext = (
    callId: string,
    now: number,
    opts: { forceHeld?: boolean } = {},
  ) => {
    const s = sessions.get(callId)
    if (!s) {
      return null
    }
    if (s.hangingUp) {
      return {
        items: [],
        done: false,
        hangingUp: true,
        transferTo: s.transferTo,
      }
    }
    if (
      s.queue.length === 0 &&
      s.held.length > 0 &&
      (opts.forceHeld || now - (s.heldSince ?? 0) >= 2000)
    ) {
      s.queue = s.held
      s.held = []
      s.heldSince = null
    }
    if (s.queue.length === 0) {
      s.playing = false
      return { items: [], done: true, hangingUp: false }
    }
    const items: Item[] = []
    while (s.queue.length > 0) {
      const item = s.queue.shift() as Item
      items.push(item)
      if (item.kind === "hangup") {
        s.hangingUp = true
        s.transferTo = item.transferTo ?? null
        break
      }
    }
    // Only a say that carries a menu replaces the session menu.
    const lastMenu = [...items]
      .reverse()
      .find((i) => i.kind === "say" && Object.keys(i.digitMap).length > 0)
    if (lastMenu?.kind === "say") {
      s.digitMap = lastMenu.digitMap
    }
    s.playing = true
    s.lastOutgoingAt = now
    return { items, done: false, hangingUp: false }
  }

  const patch = (callId: string, fields: Partial<Session>) => {
    const s = sessions.get(callId)
    if (s) {
      Object.assign(s, fields)
    }
  }

  return {
    sessions,
    create: vi.fn((s: Pick<Session, "callId" | "workspaceId" | "inboxId">) =>
      Promise.resolve(create(s)),
    ),
    get: vi.fn((callId: string) => {
      const s = sessions.get(callId)
      return Promise.resolve(s ? structuredClone(s) : null)
    }),
    takeNext: vi.fn(
      (
        callId: string,
        now: number = Date.now(),
        opts: { forceHeld?: boolean } = {},
      ) => Promise.resolve(takeNext(callId, now, opts)),
    ),
    reprompt: vi.fn((callId: string, max: number, now: number) => {
      const s = sessions.get(callId)
      if (!s || s.hangingUp) {
        return Promise.resolve({ outcome: "none" as const })
      }
      if (s.reprompts >= max) {
        return Promise.resolve({ outcome: "exhausted" as const })
      }
      s.reprompts += 1
      s.keyBuffer = ""
      if (s.prompt && s.prompt.length > 0) {
        s.playing = true
        s.lastOutgoingAt = now
        return Promise.resolve({
          outcome: "speak" as const,
          texts: [...s.prompt],
        })
      }
      return Promise.resolve({ outcome: "listen" as const })
    }),
    markInterrupted: vi.fn((callId: string, at: number) =>
      Promise.resolve(patch(callId, { lastInterruptAt: at })),
    ),
    setPending: vi.fn((callId: string, since: number | null) =>
      Promise.resolve(patch(callId, { pendingSince: since })),
    ),
    clearInputExpectation: vi.fn((callId: string) =>
      Promise.resolve(
        patch(callId, {
          pendingSince: null,
          digitMap: {},
          keyBuffer: "",
          expectingAnswer: false,
          reprompts: 0,
          prompt: null,
        }),
      ),
    ),
    appendKeys: vi.fn((callId: string, digits: string) => {
      const s = sessions.get(callId)
      if (!s || s.hangingUp) {
        return Promise.resolve(null)
      }
      s.keyBuffer += digits
      return Promise.resolve(s.keyBuffer)
    }),
    holdAnswer: vi.fn((callId: string, payload: string) => {
      const s = sessions.get(callId)
      if (!s || s.heldAnswer !== null) {
        return Promise.resolve(false)
      }
      s.heldAnswer = payload
      return Promise.resolve(true)
    }),
    takeHeldAnswer: vi.fn((callId: string) => {
      const s = sessions.get(callId)
      const held = s?.heldAnswer ?? null
      if (s) {
        s.heldAnswer = null
      }
      return Promise.resolve(held)
    }),
    takeKeys: vi.fn((callId: string) => {
      const s = sessions.get(callId)
      const keys = s?.keyBuffer ?? ""
      if (s) {
        s.keyBuffer = ""
      }
      return Promise.resolve(keys)
    }),
    markHangingUp: vi.fn((callId: string) =>
      Promise.resolve(patch(callId, { hangingUp: true })),
    ),
    end: vi.fn((callId: string) => {
      sessions.delete(callId)
      return Promise.resolve()
    }),
  }
}

const store = vi.hoisted(() => ({}) as ReturnType<typeof makeFakeStore>)
vi.mock("@chatbotx.io/redis", () => ({
  VOICE_HOLD_CAP_MS: 2000,
  voiceCallSessionStore: store,
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { decryptText: vi.fn(async () => "token") },
}))

import {
  handleTwilioWebhook,
  TwilioSignatureError,
  type VoiceTwilioAction,
} from "../src/handlers/twilio-webhook"
import { integration } from "../src/integration"

const BASE = "https://hooks.test"
const SAY_X_THEN_HANGUP = /<Say[^>]*>x<\/Say><Hangup\/>/
const NOW = 1_000_000

const makeQueue = () => ({ add: vi.fn(async () => undefined) })

const run = (p: {
  action: VoiceTwilioAction
  params?: Record<string, string>
  now?: number
  queue?: ReturnType<typeof makeQueue>
  verifySignature?: (url: string, params: Record<string, string>) => boolean
  loadPendingChallenge?: (conversationId: string) => Promise<boolean>
  speakMode?: "quickReply" | "pendingAnswer" | "keypadAnswer"
}) =>
  handleTwilioWebhook({
    action: p.action,
    speakMode: p.speakMode,
    params: { CallSid: "CA1", From: "+15551234567", ...p.params },
    config: {
      inboxId: "inbox-1",
      workspaceId: "ws-1",
      baseUrl: BASE,
      verifySignature: p.verifySignature ?? (() => true),
    },
    queue: p.queue ?? makeQueue(),
    now: p.now ?? NOW,
    loadPendingChallenge: p.loadPendingChallenge ?? (async () => false),
  })

const seed = (patch: Partial<Session> = {}) => {
  store.sessions.set("CA1", {
    provider: "twilio",
    callId: "CA1",
    workspaceId: "ws-1",
    inboxId: "inbox-1",
    contactSourceId: "+15551234567",
    conversationId: "conv-1",
    playing: false,
    queue: [],
    digitMap: {},
    startedAt: 0,
    lastOutgoingAt: NOW,
    lastInterruptAt: 0,
    pendingSince: null,
    hangingUp: false,
    transferTo: null,
    keyBuffer: "",
    expectingAnswer: false,
    heldAnswer: null,
    held: [],
    heldSince: null,
    prompt: null,
    reprompts: 0,
    ...patch,
  })
}

const isListen = (twiml: string) =>
  twiml.includes('<Gather input="dtmf speech"') &&
  twiml.includes(`${BASE}/integrations/voice/twilio/inbox-1/silence`)
const isHangup = (twiml: string) => twiml.includes("<Hangup/>")

const digitsAnswer = (digits: string, quickReplyPostback: string | null) =>
  expect.objectContaining({
    data: expect.objectContaining({
      payload: expect.objectContaining({
        kind: "digits",
        digits,
        quickReplyPostback,
      }),
    }),
  })

beforeEach(() => {
  Object.assign(store, makeFakeStore())
})

describe("handleTwilioWebhook", () => {
  it("duplicate voice webhook for same CallSid creates one session and one job", async () => {
    const queue = makeQueue()
    const params = { To: "+15550000000" }

    const first = await run({ action: "voice", params, queue })
    const second = await run({ action: "voice", params, queue })

    expect(store.sessions.size).toBe(1)
    expect(queue.add).toHaveBeenCalledTimes(1)
    expect(queue.add).toHaveBeenCalledWith("voiceCallStarted", {
      type: "voiceCallStarted",
      data: {
        integrationType: "voice",
        integrationIdentifier: "inbox-1",
        payload: {
          kind: "callStarted",
          provider: "twilio",
          callId: "CA1",
          from: "+15551234567",
          to: "+15550000000",
          at: NOW,
        },
      },
    })
    expect(store.sessions.get("CA1")?.contactSourceId).toBe("+15551234567")
    expect(isListen(first)).toBe(true)
    expect(isListen(second)).toBe(true)
    expect(first).not.toContain('numDigits="1"')
  })

  it("invalid signature throws TwilioSignatureError against the base URL", async () => {
    const verifySignature = vi.fn(() => false)
    const queue = makeQueue()

    await expect(
      run({ action: "voice", verifySignature, queue }),
    ).rejects.toBeInstanceOf(TwilioSignatureError)
    expect(verifySignature).toHaveBeenCalledWith(
      `${BASE}/integrations/voice/twilio/inbox-1/voice`,
      expect.objectContaining({ CallSid: "CA1" }),
    )
    expect(store.create).not.toHaveBeenCalled()
    expect(queue.add).not.toHaveBeenCalled()
  })

  it("gather digit 2 with digitMap {1:a,2:b} enqueues digits payload with postback b", async () => {
    seed({ digitMap: { "1": "a", "2": "b" }, pendingSince: NOW - 5000 })
    const queue = makeQueue()

    const twiml = await run({
      action: "gather",
      params: { Digits: "2" },
      queue,
    })

    expect(queue.add).toHaveBeenCalledWith("incomingMessage", {
      type: "incomingMessage",
      data: {
        integrationType: "voice",
        integrationIdentifier: "inbox-1",
        payload: {
          kind: "digits",
          provider: "twilio",
          callId: "CA1",
          from: "+15551234567",
          digits: "2",
          quickReplyPostback: "b",
          at: NOW,
        },
      },
    })
    expect(store.sessions.get("CA1")?.pendingSince).toBeNull()
    expect(store.sessions.get("CA1")?.digitMap).toEqual({})
    expect(isListen(twiml)).toBe(true)
    expect(twiml).not.toContain('numDigits="1"')
  })

  it("after a mapped keypress, silence 10s later with nothing queued hangs up", async () => {
    seed({ digitMap: { "1": "a", "2": "b" }, lastOutgoingAt: NOW })
    const queue = makeQueue()

    await run({ action: "gather", params: { Digits: "1" }, queue })
    expect(isHangup(await run({ action: "silence", now: NOW + 10_000 }))).toBe(
      true,
    )

    // The same key again is no longer a menu choice.
    seed({ digitMap: {}, lastOutgoingAt: NOW })
    await run({ action: "gather", params: { Digits: "1" }, queue })
    const second = queue.add.mock.calls[1] as unknown as [
      string,
      { data: { payload: { quickReplyPostback: string | null } } },
    ]
    expect(second[1].data.payload.quickReplyPostback).toBeNull()
  })

  it("gather: with a step challenge pending, a mapped digit still wins", async () => {
    seed({ digitMap: { "1": "a", "2": "b" } })
    const queue = makeQueue()

    await run({
      action: "gather",
      params: { Digits: "2" },
      queue,
      loadPendingChallenge: async () => true,
    })

    expect(queue.add).toHaveBeenCalledWith(
      "incomingMessage",
      expect.objectContaining({
        data: expect.objectContaining({
          payload: expect.objectContaining({ quickReplyPostback: "b" }),
        }),
      }),
    )
  })

  it("gather: with a step challenge pending, an unmapped digit ended by # answers Get User Data", async () => {
    seed({ digitMap: { "1": "a" } })
    const queue = makeQueue()

    const twiml = await run({
      action: "gather",
      params: { Digits: "7", FinishedOnKey: "#" },
      queue,
      loadPendingChallenge: async () => true,
    })

    expect(queue.add).toHaveBeenCalledWith(
      "incomingMessage",
      expect.objectContaining({
        data: expect.objectContaining({
          payload: expect.objectContaining({
            kind: "digits",
            digits: "7",
            quickReplyPostback: null,
          }),
        }),
      }),
    )
    expect(twiml).not.toContain('numDigits="1"')
  })

  it("listen mode is keypadAnswer when a step challenge and a menu are both pending", async () => {
    const loadPendingChallenge = async () => true
    seed({ digitMap: { "1": "a" }, lastOutgoingAt: NOW - 20_000 })
    const silence = await run({ action: "silence", loadPendingChallenge })
    expect(isListen(silence)).toBe(true)
    expect(silence).not.toContain('numDigits="1"')
    expect(silence).toContain('finishOnKey="#"')

    seed({ digitMap: { "1": "a" } })
    const gather = await run({
      action: "gather",
      params: {},
      loadPendingChallenge,
    })
    expect(gather).not.toContain('numDigits="1"')
  })

  it("gather: unmapped single digit while a menu is pending is ignored", async () => {
    seed({ digitMap: { "1": "a" } })
    const queue = makeQueue()

    const twiml = await run({
      action: "gather",
      params: { Digits: "7" },
      queue,
    })

    expect(queue.add).not.toHaveBeenCalled()
    expect(twiml).toContain('numDigits="1"')
  })

  it("gather: keyed answer without a menu enqueues digits without postback", async () => {
    seed()
    const queue = makeQueue()

    await run({ action: "gather", params: { Digits: "1234" }, queue })

    expect(queue.add).toHaveBeenCalledWith(
      "incomingMessage",
      expect.objectContaining({
        data: expect.objectContaining({
          payload: expect.objectContaining({
            kind: "digits",
            digits: "1234",
            quickReplyPostback: null,
          }),
        }),
      }),
    )
  })

  it("spurious speech within 2s of interrupt is dropped", async () => {
    seed({ lastInterruptAt: NOW - 1500 })
    const queue = makeQueue()

    await run({
      action: "gather",
      params: { SpeechResult: "uh", Confidence: "0" },
      queue,
    })
    expect(queue.add).not.toHaveBeenCalled()

    // Same result after the window, or with real confidence, is kept.
    await run({
      action: "gather",
      params: { SpeechResult: "hello", Confidence: "0.91" },
      queue,
    })
    expect(queue.add).toHaveBeenCalledWith("incomingMessage", {
      type: "incomingMessage",
      data: {
        integrationType: "voice",
        integrationIdentifier: "inbox-1",
        payload: {
          kind: "speech",
          provider: "twilio",
          callId: "CA1",
          from: "+15551234567",
          text: "hello",
          confidence: 0.91,
          at: NOW,
        },
      },
    })
  })

  it("spurious speech window boundary: 1999ms dropped, 2000ms kept", async () => {
    const queue = makeQueue()
    seed({ lastInterruptAt: NOW - 1999 })
    await run({
      action: "gather",
      params: { SpeechResult: "uh", Confidence: "0" },
      queue,
    })
    expect(queue.add).not.toHaveBeenCalled()

    seed({ lastInterruptAt: NOW - 2000 })
    await run({
      action: "gather",
      params: { SpeechResult: "uh", Confidence: "0" },
      queue,
    })
    expect(queue.add).toHaveBeenCalledTimes(1)
  })

  it("gather: a key pressed during playback resumes the queue", async () => {
    seed({
      playing: true,
      queue: [{ kind: "say", text: "next one", digitMap: {} }],
    })

    const twiml = await run({ action: "gather", params: { Digits: "1234" } })

    expect(twiml).toContain("next one")
    expect(twiml).toContain(`${BASE}/integrations/voice/twilio/inbox-1/next`)
  })

  it("gather: listen mode is keypadAnswer while a step challenge is pending", async () => {
    seed()
    const twiml = await run({
      action: "gather",
      params: { SpeechResult: "hi", Confidence: "0.8" },
      loadPendingChallenge: async () => true,
    })
    expect(isListen(twiml)).toBe(true)
    expect(twiml).not.toContain('numDigits="1"')
  })

  it("next: a question after a menu keeps the menu; 1 selects the quick reply", async () => {
    seed({
      playing: true,
      digitMap: { "1": "Skip" },
      queue: [{ kind: "say", text: "What is your number?", digitMap: {} }],
    })
    const queue = makeQueue()

    await run({ action: "next" })
    expect(store.sessions.get("CA1")?.digitMap).toEqual({ "1": "Skip" })

    await run({
      action: "gather",
      params: { Digits: "1" },
      queue,
      loadPendingChallenge: async () => true,
    })
    expect(queue.add).toHaveBeenCalledWith(
      "incomingMessage",
      expect.objectContaining({
        data: expect.objectContaining({
          payload: expect.objectContaining({
            digits: "1",
            quickReplyPostback: "Skip",
          }),
        }),
      }),
    )
    // Answered: the menu cannot fire again later.
    expect(store.sessions.get("CA1")?.digitMap).toEqual({})
  })

  it("gather: a keyed answer to the question clears the menu", async () => {
    seed({ digitMap: { "1": "Skip" } })
    await run({
      action: "gather",
      params: { Digits: "42", FinishedOnKey: "#" },
      loadPendingChallenge: async () => true,
    })
    expect(store.sessions.get("CA1")?.digitMap).toEqual({})
  })

  it("next: a queued question prompt is spoken in keypad-answer mode, plain text in quick-reply mode", async () => {
    const loadPendingChallenge = vi.fn(async () => true)
    seed({
      playing: true,
      queue: [
        { kind: "say", text: "Your number?", digitMap: {}, keypadAnswer: true },
      ],
    })
    const answer = await run({ action: "next", loadPendingChallenge })
    expect(answer).toContain("Your number?")
    expect(answer).not.toContain("numDigits")
    expect(answer).toContain('finishOnKey="#"')
    // Decided from the queued item: no database read per /next.
    expect(loadPendingChallenge).not.toHaveBeenCalled()

    seed({
      playing: true,
      queue: [{ kind: "say", text: "Hello", digitMap: {} }],
    })
    const menu = await run({ action: "next" })
    expect(menu).toContain('numDigits="1"')
  })

  it("next: only a batch that ends with the question prompt listens for the answer", async () => {
    seed({
      playing: true,
      queue: [
        { kind: "say", text: "Your number?", digitMap: {}, keypadAnswer: true },
        { kind: "say", text: "Something else", digitMap: {} },
      ],
    })
    expect(await run({ action: "next" })).toContain('numDigits="1"')

    seed({
      playing: true,
      queue: [
        { kind: "say", text: "Part one.", digitMap: {} },
        { kind: "say", text: "Your number?", digitMap: {}, keypadAnswer: true },
      ],
    })
    const answer = await run({ action: "next" })
    expect(answer).not.toContain("numDigits")
    expect(answer).toContain('input="dtmf speech"')
  })

  it("gather: speech from the question prompt's speak document answers the pending question", async () => {
    // The prompt is still the playing document; nothing is queued behind it.
    seed({ playing: true, digitMap: { "1": "Skip" } })
    const queue = makeQueue()

    const twiml = await run({
      action: "gather",
      params: { SpeechResult: "David", Confidence: "0.8" },
      queue,
      loadPendingChallenge: async () => true,
    })

    expect(queue.add).toHaveBeenCalledWith("incomingMessage", {
      type: "incomingMessage",
      data: {
        integrationType: "voice",
        integrationIdentifier: "inbox-1",
        payload: {
          kind: "speech",
          provider: "twilio",
          callId: "CA1",
          from: "+15551234567",
          text: "David",
          confidence: 0.8,
          at: NOW,
        },
      },
    })
    expect(store.sessions.get("CA1")?.digitMap).toEqual({})
    // Playback is over: back to listening, not stuck in "playing".
    expect(isListen(twiml)).toBe(true)
    expect(store.sessions.get("CA1")?.playing).toBe(false)
  })

  it("gather: spurious speech after a live update leaves playback and the queue alone", async () => {
    const queued = {
      kind: "say" as const,
      text: "What is your number?",
      digitMap: {},
      keypadAnswer: true,
    }
    seed({ playing: true, lastInterruptAt: NOW - 500, queue: [queued] })
    const queue = makeQueue()

    const twiml = await run({
      action: "gather",
      params: { SpeechResult: "uh", Confidence: "0" },
      queue,
      loadPendingChallenge: async () => true,
    })

    expect(queue.add).not.toHaveBeenCalled()
    expect(store.takeNext).not.toHaveBeenCalled()
    expect(store.sessions.get("CA1")?.queue).toEqual([queued])
    expect(store.sessions.get("CA1")?.playing).toBe(true)
    expect(isListen(twiml)).toBe(true)
  })

  it("gather: a hang up handed to Twilio during the pending-question read routes nothing", async () => {
    seed({ digitMap: { "1": "a" } })
    const queue = makeQueue()

    const twiml = await run({
      action: "gather",
      params: { Digits: "1" },
      queue,
      loadPendingChallenge: async () => {
        await store.markHangingUp("CA1")
        return false
      },
    })

    expect(isHangup(twiml)).toBe(true)
    expect(queue.add).not.toHaveBeenCalled()
  })

  it("keys across documents: 4 during the instruction, then 2# during the question, answer 42", async () => {
    const question = {
      kind: "say" as const,
      text: "What is your number?",
      digitMap: {},
      keypadAnswer: true,
    }
    seed({ playing: true, digitMap: { "1": "Skip" }, queue: [question] })
    const queue = makeQueue()
    const loadPendingChallenge = async () => true

    // "4" ends the instruction's speak document: kept, not submitted.
    const resumed = await run({
      action: "gather",
      params: { Digits: "4" },
      queue,
      loadPendingChallenge,
    })
    expect(queue.add).not.toHaveBeenCalled()
    expect(store.sessions.get("CA1")?.keyBuffer).toBe("4")
    expect(store.sessions.get("CA1")?.digitMap).toEqual({ "1": "Skip" })
    // Playback carries on with the question.
    expect(resumed).toContain("What is your number?")

    await run({
      action: "gather",
      params: { Digits: "2", FinishedOnKey: "#" },
      queue,
      loadPendingChallenge,
    })
    expect(queue.add).toHaveBeenCalledTimes(1)
    expect(queue.add).toHaveBeenCalledWith(
      "incomingMessage",
      digitsAnswer("42", null),
    )
    // Answered: buffer and menu are cleared.
    expect(store.sessions.get("CA1")?.keyBuffer).toBe("")
    expect(store.sessions.get("CA1")?.digitMap).toEqual({})
  })

  it("keys while a question is pending: a lone mapped 1 picks Skip, 1# is the answer", async () => {
    const loadPendingChallenge = async () => true
    const queue = makeQueue()
    seed({ playing: true, digitMap: { "1": "Skip" } })
    await run({
      action: "gather",
      params: { Digits: "1" },
      queue,
      loadPendingChallenge,
    })
    expect(queue.add).toHaveBeenLastCalledWith(
      "incomingMessage",
      digitsAnswer("1", "Skip"),
    )

    seed({ playing: true, digitMap: { "1": "Skip" } })
    await run({
      action: "gather",
      params: { Digits: "1", FinishedOnKey: "#" },
      queue,
      loadPendingChallenge,
    })
    expect(queue.add).toHaveBeenLastCalledWith(
      "incomingMessage",
      digitsAnswer("1", null),
    )

    // With keys already buffered, a 1 continues the answer instead.
    seed({ playing: true, digitMap: { "1": "Skip" }, keyBuffer: "4" })
    await run({
      action: "gather",
      params: { Digits: "1", FinishedOnKey: "#" },
      queue,
      loadPendingChallenge,
    })
    expect(queue.add).toHaveBeenLastCalledWith(
      "incomingMessage",
      digitsAnswer("41", null),
    )
  })

  it("keys while a question is pending: keys without # from a listen block are buffered, never submitted", async () => {
    seed({ playing: false, keyBuffer: "4" })
    const queue = makeQueue()
    const twiml = await run({
      action: "gather",
      params: { Digits: "2", FinishedOnKey: "" },
      queue,
      loadPendingChallenge: async () => true,
    })
    expect(queue.add).not.toHaveBeenCalled()
    expect(store.sessions.get("CA1")?.keyBuffer).toBe("42")
    // Still listening for the rest of the answer.
    expect(isListen(twiml)).toBe(true)
  })

  it("silence with a buffered partial answer re-prompts the question: not an answer, buffer dropped", async () => {
    const prompt = [
      "Enter your number then press hash.",
      "What is your number?",
    ]
    seed({
      playing: false,
      keyBuffer: "4",
      lastOutgoingAt: NOW - 12_000,
      prompt,
    })
    const queue = makeQueue()

    const twiml = await run({
      action: "silence",
      queue,
      loadPendingChallenge: async () => true,
    })

    expect(queue.add).not.toHaveBeenCalled()
    expect(store.sessions.get("CA1")?.keyBuffer).toBe("")
    // The instruction and the question, in one answer-mode Gather.
    expect(twiml).toContain(prompt[0])
    expect(twiml).toContain(prompt[1])
    expect(twiml).toContain("gather?m=a")
    expect(twiml).not.toContain("numDigits")

    // No question pending: buffered keys are not an answer to anything.
    seed({ playing: false, keyBuffer: "42", lastOutgoingAt: NOW - 5000 })
    const other = makeQueue()
    await run({ action: "silence", queue: other })
    expect(other.add).not.toHaveBeenCalled()
  })

  it("silence on a pending question: two re-prompts with the prompt texts, then hang up", async () => {
    const prompt = ["Enter your number.", "What is your number?"]
    const loadPendingChallenge = async () => true
    seed({ playing: false, lastOutgoingAt: NOW - 15_000, prompt })
    const queue = makeQueue()

    for (const n of [1, 2]) {
      const twiml = await run({
        action: "silence",
        queue,
        loadPendingChallenge,
      })
      expect(twiml).toContain("Enter your number.")
      expect(twiml).toContain("What is your number?")
      expect(twiml).toContain("gather?m=a")
      expect(store.sessions.get("CA1")?.reprompts).toBe(n)
      // The re-prompt ends; the queue is empty, back to listening.
      expect(
        isListen(await run({ action: "next", loadPendingChallenge })),
      ).toBe(true)
    }
    expect(
      isHangup(await run({ action: "silence", queue, loadPendingChallenge })),
    ).toBe(true)
    expect(store.sessions.get("CA1")?.hangingUp).toBe(true)
    expect(queue.add).not.toHaveBeenCalled()
  })

  it("silence on a pending question with no recorded prompt keeps listening within the same count", async () => {
    const loadPendingChallenge = async () => true
    seed({ playing: false, lastOutgoingAt: NOW - 15_000 })
    expect(
      isListen(await run({ action: "silence", loadPendingChallenge })),
    ).toBe(true)
    expect(
      isListen(await run({ action: "silence", loadPendingChallenge })),
    ).toBe(true)
    expect(
      isHangup(await run({ action: "silence", loadPendingChallenge })),
    ).toBe(true)
  })

  it("speech from a pre-question text's speak document answers the pending question and clears the buffer", async () => {
    const question = {
      kind: "say" as const,
      text: "What is your name?",
      digitMap: {},
      keypadAnswer: true,
    }
    seed({ playing: true, keyBuffer: "4", queue: [question] })
    const queue = makeQueue()

    const twiml = await run({
      action: "gather",
      params: { SpeechResult: "Michael", Confidence: "0.8" },
      queue,
      loadPendingChallenge: async () => true,
    })

    expect(queue.add).toHaveBeenCalledWith(
      "incomingMessage",
      expect.objectContaining({
        data: expect.objectContaining({
          payload: expect.objectContaining({ kind: "speech", text: "Michael" }),
        }),
      }),
    )
    expect(store.sessions.get("CA1")?.keyBuffer).toBe("")
    // Resumes the queue, as for any accepted input while speaking.
    expect(twiml).toContain("What is your name?")
  })

  it("next: a pending-mode item is spoken in pending mode", async () => {
    seed({
      playing: true,
      queue: [
        { kind: "say", text: "Your name", digitMap: {}, pendingAnswer: true },
      ],
    })
    const twiml = await run({ action: "next" })
    expect(twiml).toContain('input="dtmf speech"')
    expect(twiml).toContain('timeout="1"')
    expect(twiml).not.toContain("numDigits")
  })

  describe("# detection (FinishedOnKey, with a defensive fallback on the speak-mode tag)", () => {
    const pending = async () => true

    it("FinishedOnKey absent, answer-mode document: 42 is the answer at once", async () => {
      seed({ playing: true })
      const queue = makeQueue()
      await run({
        action: "gather",
        params: { Digits: "42" },
        speakMode: "keypadAnswer",
        queue,
        loadPendingChallenge: pending,
      })
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        digitsAnswer("42", null),
      )
    })

    it("FinishedOnKey absent, answer-mode document: 1 with a Skip menu is the answer 1", async () => {
      seed({ playing: true, digitMap: { "1": "Skip" } })
      const queue = makeQueue()
      await run({
        action: "gather",
        params: { Digits: "1" },
        speakMode: "keypadAnswer",
        queue,
        loadPendingChallenge: pending,
      })
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        digitsAnswer("1", null),
      )
    })

    it("FinishedOnKey absent, pending-mode document: 4 is buffered", async () => {
      seed({ playing: true })
      const queue = makeQueue()
      await run({
        action: "gather",
        params: { Digits: "4" },
        speakMode: "pendingAnswer",
        queue,
        loadPendingChallenge: pending,
      })
      expect(queue.add).not.toHaveBeenCalled()
      expect(store.sessions.get("CA1")?.keyBuffer).toBe("4")
    })

    it("FinishedOnKey=# from a pending-mode document with buffer 4 and digits 2: 42", async () => {
      seed({ playing: true, keyBuffer: "4" })
      const queue = makeQueue()
      await run({
        action: "gather",
        params: { Digits: "2", FinishedOnKey: "#" },
        speakMode: "pendingAnswer",
        queue,
        loadPendingChallenge: pending,
      })
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        digitsAnswer("42", null),
      )
    })

    it("FinishedOnKey present but empty from an answer-mode document is not finished", async () => {
      seed({ playing: true })
      const queue = makeQueue()
      await run({
        action: "gather",
        params: { Digits: "42", FinishedOnKey: "" },
        speakMode: "keypadAnswer",
        queue,
        loadPendingChallenge: pending,
      })
      expect(queue.add).not.toHaveBeenCalled()
      expect(store.sessions.get("CA1")?.keyBuffer).toBe("42")
    })

    it("the signature is checked over the tagged gather URL", async () => {
      seed()
      const verifySignature = vi.fn(() => true)
      await run({
        action: "gather",
        params: { Digits: "1" },
        speakMode: "keypadAnswer",
        verifySignature,
      })
      expect(verifySignature).toHaveBeenCalledWith(
        `${BASE}/integrations/voice/twilio/inbox-1/gather?m=a`,
        expect.anything(),
      )
    })
  })

  describe("early window: the question's node is on the line, its challenge not written yet", () => {
    let challengeWritten = false
    const loadPendingChallenge = async () => challengeWritten
    beforeEach(() => {
      challengeWritten = false
    })

    it("speech is held, then submitted once when a webhook sees the challenge", async () => {
      seed({
        playing: true,
        expectingAnswer: true,
        queue: [
          {
            kind: "say",
            text: "What is your name?",
            digitMap: {},
            keypadAnswer: true,
          },
        ],
      })
      const queue = makeQueue()

      await run({
        action: "gather",
        params: { SpeechResult: "Michael", Confidence: "0.8" },
        speakMode: "pendingAnswer",
        queue,
        loadPendingChallenge,
      })
      expect(queue.add).not.toHaveBeenCalled()
      expect(store.sessions.get("CA1")?.heldAnswer).toContain("Michael")

      // The question is spoken; when it ends the queue is empty and the
      // listen-mode read finds the challenge: the held answer goes now.
      challengeWritten = true
      await run({ action: "next", queue, loadPendingChallenge })
      await run({ action: "next", queue, loadPendingChallenge })
      expect(queue.add).toHaveBeenCalledTimes(1)
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        expect.objectContaining({
          data: expect.objectContaining({
            payload: expect.objectContaining({
              kind: "speech",
              text: "Michael",
            }),
          }),
        }),
      )
      expect(store.sessions.get("CA1")?.heldAnswer).toBeNull()

      // Never twice.
      await run({ action: "silence", queue, loadPendingChallenge })
      expect(queue.add).toHaveBeenCalledTimes(1)
    })

    it("4 in the early window, then 2# once the challenge exists: 42", async () => {
      seed({ playing: true, expectingAnswer: true, digitMap: { "1": "Skip" } })
      const queue = makeQueue()

      await run({
        action: "gather",
        params: { Digits: "4", FinishedOnKey: "" },
        speakMode: "pendingAnswer",
        queue,
        loadPendingChallenge,
      })
      // Not dropped as an unmapped menu key: buffered.
      expect(queue.add).not.toHaveBeenCalled()
      expect(store.sessions.get("CA1")?.keyBuffer).toBe("4")

      challengeWritten = true
      await run({
        action: "gather",
        params: { Digits: "2", FinishedOnKey: "#" },
        speakMode: "keypadAnswer",
        queue,
        loadPendingChallenge,
      })
      expect(queue.add).toHaveBeenCalledTimes(1)
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        digitsAnswer("42", null),
      )
    })

    it("42# completed in the early window is held and submitted by /silence once the challenge exists", async () => {
      seed({ playing: true, expectingAnswer: true, keyBuffer: "4" })
      const queue = makeQueue()
      await run({
        action: "gather",
        params: { Digits: "2", FinishedOnKey: "#" },
        speakMode: "pendingAnswer",
        queue,
        loadPendingChallenge,
      })
      expect(queue.add).not.toHaveBeenCalled()

      challengeWritten = true
      Object.assign(store.sessions.get("CA1") ?? {}, { playing: false })
      await run({ action: "silence", queue, loadPendingChallenge })
      expect(queue.add).toHaveBeenCalledTimes(1)
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        digitsAnswer("42", null),
      )
    })

    it("a held answer is submitted when the call ends, not dropped", async () => {
      seed({ heldAnswer: JSON.stringify({ kind: "speech", text: "Michael" }) })
      const queue = makeQueue()
      await run({
        action: "status",
        params: { CallStatus: "completed" },
        queue,
      })
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        expect.objectContaining({
          data: expect.objectContaining({
            payload: { kind: "speech", text: "Michael" },
          }),
        }),
      )
      expect(store.sessions.has("CA1")).toBe(false)
    })

    it("a lone mapped digit in the early window still picks its quick reply at once", async () => {
      seed({ playing: true, expectingAnswer: true, digitMap: { "1": "Skip" } })
      const queue = makeQueue()
      await run({
        action: "gather",
        params: { Digits: "1", FinishedOnKey: "" },
        speakMode: "pendingAnswer",
        queue,
        loadPendingChallenge,
      })
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        digitsAnswer("1", "Skip"),
      )
    })
  })

  describe("instruction + question spoken as one Gather", () => {
    const instruction = {
      kind: "say" as const,
      text: "Enter your number then press hash, or press 1 to skip.",
      digitMap: { "1": "Skip" },
      pendingAnswer: true,
      held: true,
      promptPart: true,
    }
    const question = {
      kind: "say" as const,
      text: "What is your number?",
      digitMap: {},
      keypadAnswer: true,
      promptPart: true,
    }

    it("next: a queued batch of held instruction + question is one answer-mode document", async () => {
      seed({ playing: true, queue: [instruction, question] })
      const twiml = await run({ action: "next" })
      expect(twiml.match(/<Gather /g)).toHaveLength(1)
      expect(twiml).toContain(instruction.text)
      expect(twiml).toContain(question.text)
      expect(twiml).toContain("gather?m=a")
      expect(twiml).toContain('timeout="5"')
    })

    it("next: held text waits for its question until the cap, then is spoken alone", async () => {
      seed({ playing: true, held: [instruction], heldSince: NOW - 1000 })
      expect(isListen(await run({ action: "next" }))).toBe(true)
      expect(store.sessions.get("CA1")?.held).toHaveLength(1)

      const spoken = await run({ action: "next", now: NOW + 1000 })
      expect(spoken).toContain(instruction.text)
      expect(spoken).toContain("gather?m=p")
      expect(store.sessions.get("CA1")?.held).toEqual([])
    })

    it("silence releases held text at once", async () => {
      seed({ playing: false, held: [instruction], heldSince: NOW - 500 })
      const twiml = await run({
        action: "silence",
        loadPendingChallenge: async () => false,
      })
      expect(twiml).toContain(instruction.text)
      expect(store.sessions.get("CA1")?.held).toEqual([])
    })

    it("a lone mapped 1 in the merged Gather picks Skip", async () => {
      seed({ playing: true, digitMap: { "1": "Skip" } })
      const queue = makeQueue()
      await run({
        action: "gather",
        params: { Digits: "1", FinishedOnKey: "" },
        speakMode: "keypadAnswer",
        queue,
        loadPendingChallenge: async () => true,
      })
      expect(queue.add).toHaveBeenCalledWith(
        "incomingMessage",
        digitsAnswer("1", "Skip"),
      )
    })
  })

  it("next with [say x, hangup] returns Say x then Hangup", async () => {
    seed({
      playing: true,
      queue: [{ kind: "say", text: "x", digitMap: {} }, { kind: "hangup" }],
    })

    const twiml = await run({ action: "next" })

    expect(twiml).toMatch(SAY_X_THEN_HANGUP)
  })

  it("next: queued says are spoken, empty queue goes back to listening", async () => {
    seed({
      playing: true,
      queue: [{ kind: "say", text: "two", digitMap: { "1": "a" } }],
    })

    const speak = await run({ action: "next" })
    expect(speak).toContain("two")
    expect(speak).toContain(`${BASE}/integrations/voice/twilio/inbox-1/next`)

    const listen = await run({ action: "next" })
    expect(isListen(listen)).toBe(true)
    expect(listen).toContain('numDigits="1"')
    expect(store.sessions.get("CA1")?.playing).toBe(false)
  })

  it("silence: idle 10s → Hangup; idle 9s → listen; a pending step challenge is not an idle hang up", async () => {
    seed({ lastOutgoingAt: NOW - 9000 })
    expect(isListen(await run({ action: "silence" }))).toBe(true)

    seed({ lastOutgoingAt: NOW - 10_000 })
    expect(isHangup(await run({ action: "silence" }))).toBe(true)

    const loadPendingChallenge = vi.fn(async () => true)
    seed({ lastOutgoingAt: NOW - 70_000 })
    const pending = await run({ action: "silence", loadPendingChallenge })
    expect(isListen(pending)).toBe(true)
    expect(loadPendingChallenge).toHaveBeenCalledWith("conv-1")
  })

  it("silence: the 60s window counts the first ~10s listen block", async () => {
    seed({ lastOutgoingAt: NOW - 20_000, digitMap: { "1": "a" } })

    const twiml = await run({ action: "silence" })

    expect(isListen(twiml)).toBe(true)
    expect(store.sessions.get("CA1")?.pendingSince).toBe(NOW - 10_000)

    // Silences every ~10 s: still listening at 50 s, hung up 60 s in.
    expect(isListen(await run({ action: "silence", now: NOW + 40_000 }))).toBe(
      true,
    )
    expect(isHangup(await run({ action: "silence", now: NOW + 50_000 }))).toBe(
      true,
    )
  })

  it("silence: the window never starts before the last outgoing message", async () => {
    seed({ lastOutgoingAt: NOW - 3000, digitMap: { "1": "a" } })
    await run({ action: "silence" })
    expect(store.sessions.get("CA1")?.pendingSince).toBe(NOW - 3000)
  })

  it("silence: stale playing for 16s resumes from queue", async () => {
    seed({
      playing: true,
      lastOutgoingAt: NOW - 16_000,
      queue: [{ kind: "say", text: "still here", digitMap: {} }],
    })
    const speak = await run({ action: "silence" })
    expect(speak).toContain("still here")
    expect(store.takeNext).toHaveBeenCalledWith("CA1", NOW, {
      forceHeld: undefined,
    })

    // Playing but fresh (a deliver just raced in): keep listening.
    seed({ playing: true, lastOutgoingAt: NOW - 3000 })
    expect(isListen(await run({ action: "silence" }))).toBe(true)

    // Stale with nothing queued: back to listening.
    seed({ playing: true, lastOutgoingAt: NOW - 16_000 })
    expect(isListen(await run({ action: "silence" }))).toBe(true)
    expect(store.sessions.get("CA1")?.playing).toBe(false)
  })

  it("a hangup popped on /next: a racing /gather hangs up and routes nothing", async () => {
    seed({
      playing: true,
      queue: [{ kind: "say", text: "x", digitMap: {} }, { kind: "hangup" }],
    })
    const queue = makeQueue()

    expect(await run({ action: "next" })).toMatch(SAY_X_THEN_HANGUP)
    expect(store.sessions.get("CA1")?.hangingUp).toBe(true)

    const gather = await run({
      action: "gather",
      params: { Digits: "2" },
      queue,
    })
    expect(isHangup(gather)).toBe(true)
    expect(queue.add).not.toHaveBeenCalled()
    expect(isHangup(await run({ action: "next" }))).toBe(true)
    expect(isHangup(await run({ action: "silence" }))).toBe(true)
    expect(isHangup(await run({ action: "voice", queue }))).toBe(true)
    expect(queue.add).not.toHaveBeenCalled()
  })

  it("a hangup returned by /silence marks the call; later webhooks hang up", async () => {
    seed({ lastOutgoingAt: NOW - 10_000 })
    const queue = makeQueue()

    expect(isHangup(await run({ action: "silence" }))).toBe(true)
    expect(store.markHangingUp).toHaveBeenCalledWith("CA1")

    const gather = await run({
      action: "gather",
      params: { SpeechResult: "hello", Confidence: "0.9" },
      queue,
    })
    expect(isHangup(gather)).toBe(true)
    expect(queue.add).not.toHaveBeenCalled()
  })

  it("a pending-window hangup on /silence also marks the call", async () => {
    seed({
      digitMap: { "1": "a" },
      lastOutgoingAt: NOW - 70_000,
      pendingSince: NOW - 60_000,
    })
    expect(isHangup(await run({ action: "silence" }))).toBe(true)
    expect(store.sessions.get("CA1")?.hangingUp).toBe(true)
  })

  it("status completed ends the session", async () => {
    seed()
    const out = await run({
      action: "status",
      params: { CallStatus: "completed" },
    })
    expect(out).toBe("")
    expect(store.end).toHaveBeenCalledWith("CA1")
    expect(store.sessions.has("CA1")).toBe(false)

    seed()
    await run({ action: "status", params: { CallStatus: "in-progress" } })
    expect(store.sessions.has("CA1")).toBe(true)
  })

  it("silence: no re-prompt on a call that is already hanging up", async () => {
    seed({
      playing: false,
      prompt: ["What is your number?"],
      lastOutgoingAt: NOW - 15_000,
    })
    // The hang up lands between the session read and the re-prompt.
    store.reprompt.mockImplementationOnce(async () => ({ outcome: "none" }))
    const twiml = await run({
      action: "silence",
      loadPendingChallenge: async () => true,
    })
    expect(isHangup(twiml)).toBe(true)
    expect(twiml).not.toContain("What is your number?")
  })

  it("a callback for an unknown call hangs up", async () => {
    expect(isHangup(await run({ action: "next" }))).toBe(true)
    expect(isHangup(await run({ action: "gather" }))).toBe(true)
  })

  it("handleRequest parses the form post and runs the action", async () => {
    const queue = makeQueue()
    const twiml = await integration.handleRequest({
      config: {
        action: "voice",
        inboxId: "inbox-1",
        workspaceId: "ws-1",
        baseUrl: BASE,
        verifySignature: () => true,
        now: NOW,
        loadPendingChallenge: async () => false,
      } as never,
      req: new Request(`${BASE}/integrations/voice/twilio/inbox-1/voice`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "CallSid=CA9&From=%2B15551234567&To=%2B15550000000",
      }),
      queue,
    })
    expect(isListen(String(twiml))).toBe(true)
    expect(store.sessions.has("CA9")).toBe(true)
    expect(queue.add).toHaveBeenCalledTimes(1)
  })

  it("handleRequest reads the speak-mode tag from the gather URL", async () => {
    seed({ playing: true })
    const queue = makeQueue()
    const verifySignature = vi.fn(() => true)
    await integration.handleRequest({
      config: {
        action: "gather",
        inboxId: "inbox-1",
        workspaceId: "ws-1",
        baseUrl: BASE,
        verifySignature,
        now: NOW,
        loadPendingChallenge: async () => true,
      } as never,
      req: new Request(`${BASE}/integrations/voice/twilio/inbox-1/gather?m=a`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "CallSid=CA1&From=%2B15551234567&Digits=42",
      }),
      queue,
    })
    expect(verifySignature).toHaveBeenCalledWith(
      `${BASE}/integrations/voice/twilio/inbox-1/gather?m=a`,
      expect.anything(),
    )
    // No FinishedOnKey, answer-mode document: the keys are the answer.
    expect(queue.add).toHaveBeenCalledWith(
      "incomingMessage",
      digitsAnswer("42", null),
    )
  })
  describe("a transfer already handed to Twilio stays a transfer", () => {
    const DIAL = "<Dial><Number>+15550001111</Number></Dial>"

    it.each([
      ["silence", {}],
      ["next", {}],
      ["gather", { Digits: "1" }],
      ["gather", { SpeechResult: "hello", Confidence: "0.9" }],
    ] as const)("%s answers with the same Dial %o", async (action, params) => {
      seed({ hangingUp: true, transferTo: "+15550001111", playing: true })
      const queue = makeQueue()
      const twiml = await run({ action, params, queue })
      expect(twiml).toContain(DIAL)
      expect(isHangup(twiml)).toBe(false)
      expect(queue.add).not.toHaveBeenCalled()
    })

    it("voice re-entry answers with the same Dial", async () => {
      seed({ hangingUp: true, transferTo: "+15550001111" })
      const twiml = await run({ action: "voice" })
      expect(twiml).toContain(DIAL)
    })

    it("silence with a pending question answers with the same Dial", async () => {
      seed({ hangingUp: true, transferTo: "+15550001111" })
      const twiml = await run({
        action: "silence",
        loadPendingChallenge: async () => true,
      })
      expect(twiml).toContain(DIAL)
    })

    it("a plain hang up still answers with Hangup", async () => {
      seed({ hangingUp: true, transferTo: null, playing: true })
      expect(isHangup(await run({ action: "silence" }))).toBe(true)
      expect(isHangup(await run({ action: "next" }))).toBe(true)
    })
  })
})
