import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

type FakeMessage = {
  id: string
  createdAt: Date
  /** Exact microsecond text; defaults to the Date's own time. */
  createdAtText?: string
  messageType: "incoming" | "outgoing"
}
type FakeTouch = {
  id: string
  occurredAt: Date
  provider: "meta" | "google" | "tiktok"
  adId: string | null
  adGroupId: string | null
  campaignId: string | null
  channel: string
}
type FakeFact = Record<string, unknown> & { revision: string }

const state = vi.hoisted(() => ({
  messages: [] as FakeMessage[],
  touches: [] as FakeTouch[],
  facts: new Map<string, FakeFact>(),
  workspaceWritable: true,
  contactLive: true,
  conversationIds: ["dm-1"] as string[],
  listFailure: null as Error | null,
  listCalls: [] as Record<string, unknown>[],
  findManyCalls: 0,
  countedSinceWrites: 0,
  storedPassedToUpsert: [] as (Record<string, unknown> | null)[],
}))

const textOf = (date: Date): string => date.toISOString().replace("Z", "000Z")
const exactTextOf = (message: FakeMessage): string =>
  message.createdAtText ?? textOf(message.createdAt)
const microsOf = (text: string): number => {
  const [whole = "", fraction = ""] = text.replace("Z", "").split(".")
  return Date.parse(`${whole}Z`) * 1000 + Number(fraction.padEnd(6, "0"))
}
const boundOf = (bound: { at: string; plusMicros?: number }): number =>
  microsOf(bound.at) + (bound.plusMicros ?? 0)

vi.mock("@chatbotx.io/database/client", async () => {
  const { sql: sqlTag } = await import("drizzle-orm")
  return {
    db: {
      transaction: (run: (tx: unknown) => Promise<void>) =>
        run({ execute: vi.fn() }),
    },
    sql: sqlTag,
  }
})

vi.mock(
  "@chatbotx.io/database/repositories/advertising-attribution-fact",
  () => ({
    NO_ORDER_COLUMNS: {
      orderStatus: null,
      paymentStatus: null,
      orderAcceptedAt: null,
      orderAcceptedAtSource: null,
      value: null,
      currency: null,
    },
    advertisingAttributionFactRepository: {
      findMany: (input: { outcomeType: string; outcomeKeys: string[] }) => {
        state.findManyCalls += 1
        return Promise.resolve(
          input.outcomeKeys.flatMap((outcomeKey) => {
            const fact = state.facts.get(`${input.outcomeType}|${outcomeKey}`)
            return fact ? [fact] : []
          }),
        )
      },
      upsert: (
        payload: Record<string, unknown>,
        passed: Record<string, unknown> | null,
      ) => {
        state.storedPassedToUpsert.push(passed)
        const key = `${payload.outcomeType}|${payload.outcomeKey}`
        const stored = state.facts.get(key)
        const same =
          stored &&
          Object.entries(payload).every(
            ([field, value]) =>
              JSON.stringify(stored[field]) === JSON.stringify(value),
          )
        if (!same) {
          state.facts.set(key, {
            ...payload,
            revision: String(Number(stored?.revision ?? 0) + 1),
          })
        }
        return Promise.resolve(!same)
      },
    },
  }),
)

vi.mock("@chatbotx.io/database/repositories/instance-setting", () => ({
  instanceSettingRepository: {
    getOrCreate: (_key: string, value: string) => {
      state.countedSinceWrites += 1
      return Promise.resolve(value)
    },
  },
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  contactInboxRepository: {
    findModelByIdForWorkspace: () =>
      Promise.resolve({
        id: "ci-1",
        contactId: "contact-1",
        inboxId: "inbox-1",
        channel: "messenger",
      }),
  },
  contactReferralEventRepository: {
    findWinningAdTouch: ({ at }: { at: string }) => {
      const touch = state.touches
        .filter((candidate) => candidate.occurredAt <= new Date(at))
        .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())[0]
      return Promise.resolve(touch ?? null)
    },
  },
  contactRepository: {
    lockLiveIds: () =>
      Promise.resolve(new Set(state.contactLive ? ["contact-1"] : [])),
  },
  createMessageRepository: () =>
    Promise.resolve({
      listEligibleDirectMessages: (params: {
        createdAfter: { at: string; plusMicros?: number }
        createdThrough: { at: string; plusMicros?: number }
        after?: { createdAt: string; id: string }
        incomingOnly: boolean
        limit: number
      }) => {
        state.listCalls.push(params)
        if (state.listFailure) {
          return Promise.reject(state.listFailure)
        }
        const rows = state.messages
          .filter(
            (message) =>
              microsOf(exactTextOf(message)) > boundOf(params.createdAfter) &&
              microsOf(exactTextOf(message)) <=
                boundOf(params.createdThrough) &&
              (!params.incomingOnly || message.messageType === "incoming"),
          )
          .map((message) => ({
            ...message,
            createdAtText: exactTextOf(message),
          }))
          .filter(
            (row) =>
              !params.after ||
              row.createdAtText > params.after.createdAt ||
              (row.createdAtText === params.after.createdAt &&
                BigInt(row.id) > BigInt(params.after.id)),
          )
          .sort(
            (a, b) =>
              a.createdAtText.localeCompare(b.createdAtText) ||
              Number(BigInt(a.id) - BigInt(b.id)),
          )
        return Promise.resolve(rows.slice(0, params.limit))
      },
    }),
  listDirectConversationIdsByContact: () =>
    Promise.resolve(state.conversationIds),
  workspaceRepository: {
    lockWorkspaceForChildWrite: () => Promise.resolve(state.workspaceWritable),
  },
}))

const { adsAttributionService, RECOUNT_PAGE_SIZE } = await import(
  "../src/ads-attribution/service"
)

const DAY_MS = 24 * 60 * 60 * 1000
const T0 = new Date("2026-12-01T10:00:00.000Z")
const at = (days: number, extraMs = 0) =>
  new Date(T0.getTime() + days * DAY_MS + extraMs)

const incoming = (id: string, createdAt: Date): FakeMessage => ({
  id,
  createdAt,
  messageType: "incoming",
})
const outgoing = (id: string, createdAt: Date): FakeMessage => ({
  id,
  createdAt,
  messageType: "outgoing",
})
const touch = (id: string, occurredAt: Date, adId: string): FakeTouch => ({
  id,
  occurredAt,
  provider: "meta",
  adId,
  adGroupId: null,
  campaignId: `campaign-${adId}`,
  channel: "messenger",
})

const base = { workspaceId: "ws-1", contactInboxId: "ci-1" }
const messageJob = (
  message: FakeMessage,
  flags: { conversationCandidate?: boolean; phone?: boolean } = {},
) =>
  adsAttributionService.processMessage({
    ...base,
    messageId: message.id,
    messageCreatedAt: message.createdAt.toISOString(),
    conversationCandidate: flags.conversationCandidate ?? true,
    phone: flags.phone ?? false,
  })
const recount = (
  from: Date,
  to: Date,
  cursor?: { createdAt: string; id: string },
) =>
  adsAttributionService.recount({
    ...base,
    from: from.toISOString(),
    to: to.toISOString(),
    cursor,
  })

/** Runs recount pages until the range is done. */
const recountAll = async (from: Date, to: Date): Promise<void> => {
  let cursor: { createdAt: string; id: string } | null | undefined
  do {
    cursor = await recount(from, to, cursor ?? undefined)
  } while (cursor)
}

const conversationFact = (id: string) =>
  state.facts.get(`conversationStarted|${id}`)
const phoneFact = (id: string) => state.facts.get(`phoneCaptured|phone:${id}`)

describe("adsAttributionService", () => {
  beforeEach(() => {
    state.messages = []
    state.touches = []
    state.facts = new Map()
    state.workspaceWritable = true
    state.contactLive = true
    state.conversationIds = ["dm-1"]
    state.listFailure = null
    state.listCalls = []
    state.findManyCalls = 0
    state.storedPassedToUpsert = []
    delete process.env.ADS_ATTRIBUTION_FACTS_ENABLED
  })
  afterEach(() => {
    delete process.env.ADS_ATTRIBUTION_FACTS_ENABLED
  })

  describe("conversation start", () => {
    test("a message first sent by the shop, answered 3 days later, is not a start", async () => {
      const reply = incoming("2", at(3))
      state.messages = [outgoing("1", at(0)), reply]

      await messageJob(reply)

      expect(conversationFact("2")).toBeUndefined()
    })

    test("an answer exactly 7 days after the shop's message is a start", async () => {
      const reply = incoming("2", at(7))
      state.messages = [outgoing("1", at(0)), reply]

      await messageJob(reply)

      expect(conversationFact("2")).toMatchObject({
        state: "organic",
        outcomeOccurredAt: reply.createdAt,
        contactId: "contact-1",
        contactInboxId: "ci-1",
      })
    })

    test("two messages at once make exactly one start, whichever job runs first", async () => {
      const first = incoming("1", at(0))
      const second = incoming("2", at(0, 5))
      state.messages = [first, second]

      await messageJob(second)
      await messageJob(first)

      expect(conversationFact("1")?.state).toBe("organic")
      expect(conversationFact("2")).toBeUndefined()
    })

    test("a start counted before an earlier message became visible is retracted by that message's job", async () => {
      const first = incoming("1", at(0))
      const second = incoming("2", at(0, 5))
      state.messages = [second]
      await messageJob(second)
      expect(conversationFact("2")?.state).toBe("organic")

      state.messages = [first, second]
      await messageJob(first)

      expect(conversationFact("1")?.state).toBe("organic")
      expect(conversationFact("2")?.state).toBe("retracted")
    })

    test("two messages within one millisecond make one start, ordered by their exact time", async () => {
      const sameMillisecond = at(0)
      const first: FakeMessage = {
        ...incoming("1", sameMillisecond),
        createdAtText: "2026-12-01T10:00:00.000100Z",
      }
      const second: FakeMessage = {
        ...incoming("2", sameMillisecond),
        createdAtText: "2026-12-01T10:00:00.000900Z",
      }
      state.messages = [first, second]

      await messageJob(second)
      await messageJob(first)

      expect(conversationFact("1")?.state).toBe("organic")
      expect(conversationFact("2")).toBeUndefined()
    })

    test("a redelivered job for one message writes one fact and does not bump its revision", async () => {
      const first = incoming("1", at(0))
      state.messages = [first]

      await messageJob(first)
      await messageJob(first)

      expect(state.facts.size).toBe(1)
      expect(conversationFact("1")?.revision).toBe("1")
    })

    test("a message deleted before its job ran retracts the fact it had", async () => {
      const first = incoming("1", at(0))
      state.messages = [first]
      await messageJob(first)

      state.messages = []
      await messageJob(first)

      expect(conversationFact("1")?.state).toBe("retracted")
    })

    test("a message that is not a candidate settles no conversation fact", async () => {
      const first = incoming("1", at(0))
      state.messages = [first]

      await messageJob(first, { conversationCandidate: false })

      expect(conversationFact("1")).toBeUndefined()
    })

    test("every direct thread of the contact is searched, e.g. several email threads", async () => {
      state.conversationIds = ["dm-1", "thread-2"]
      const first = incoming("1", at(0))
      state.messages = [first]

      await messageJob(first)

      expect(state.listCalls.length).toBeGreaterThan(0)
      for (const call of state.listCalls) {
        expect(call.conversationIds).toEqual(["dm-1", "thread-2"])
      }
    })
  })

  describe("recount", () => {
    test("history imported before a start retracts it and takes the start", async () => {
      const live = incoming("20", at(10))
      state.messages = [live]
      await messageJob(live)
      expect(conversationFact("20")?.state).toBe("organic")

      const imported = incoming("10", at(7))
      state.messages = [imported, live]
      await recount(at(7), at(7 + 7))

      expect(conversationFact("10")?.state).toBe("organic")
      expect(conversationFact("20")?.state).toBe("retracted")
    })

    test("a touch detected late credits a start that was organic, then a newer touch moves it", async () => {
      const first = incoming("1", at(0))
      state.messages = [first]
      await messageJob(first)
      expect(conversationFact("1")).toMatchObject({
        state: "organic",
        referralEventId: null,
        revision: "1",
      })

      state.touches = [touch("t1", at(0, -1000), "ad-A")]
      await recount(at(0, -1000), at(7))
      expect(conversationFact("1")).toMatchObject({
        state: "attributed",
        network: "meta",
        adKey: "ad-A",
        campaignId: "campaign-ad-A",
        referralEventId: "t1",
        touchAt: at(0, -1000),
        revision: "2",
      })

      state.touches = [...state.touches, touch("t2", at(0, -500), "ad-B")]
      await recount(at(0, -500), at(7))
      expect(conversationFact("1")).toMatchObject({
        adKey: "ad-B",
        referralEventId: "t2",
        revision: "3",
      })
    })

    test("a recount that changes nothing leaves the revision alone", async () => {
      const first = incoming("1", at(0))
      state.messages = [first]
      await messageJob(first)

      await recount(at(0), at(7))

      expect(conversationFact("1")?.revision).toBe("1")
    })

    test("a Google touch is keyed by ad group and ad", async () => {
      const first = incoming("1", at(0))
      state.messages = [first]
      state.touches = [
        {
          ...touch("t1", at(0, -1000), "ad-A"),
          provider: "google",
          adGroupId: "group-9",
        },
      ]

      await messageJob(first)

      expect(conversationFact("1")).toMatchObject({
        network: "google",
        adKey: "group-9~ad-A",
      })
    })

    test("a Google touch without an ad group names no ad but still credits the start", async () => {
      const first = incoming("1", at(0))
      state.messages = [first]
      state.touches = [
        { ...touch("t1", at(0, -1000), "ad-A"), provider: "google" },
      ]

      await messageJob(first)

      expect(conversationFact("1")).toMatchObject({
        state: "attributed",
        network: "google",
        adKey: null,
        referralEventId: "t1",
      })
    })

    test("a page is decided from one read of the window and one read of the stored facts, and the stored row is passed to the write", async () => {
      state.messages = [
        incoming("1", at(0)),
        incoming("2", at(0, 1000)),
        incoming("3", at(10)),
      ]
      await recountAll(at(0, -1), at(11))
      state.listCalls = []
      state.findManyCalls = 0
      state.storedPassedToUpsert = []
      state.touches = [touch("t1", at(0, -1000), "ad-A")]

      const cursor = await recount(at(0, -1), at(11))

      // The page, the first message's predecessor, and the later messages up to the page end.
      expect(state.listCalls).toHaveLength(3)
      // Conversation facts and phone facts, once each.
      expect(state.findManyCalls).toBe(2)
      expect(cursor).toEqual({ createdAt: textOf(at(0, 1000)), id: "2" })
      expect(conversationFact("1")?.state).toBe("attributed")
      expect(conversationFact("2")).toBeUndefined()
      expect(state.storedPassedToUpsert.filter(Boolean).length).toBeGreaterThan(
        0,
      )
    })

    test("a touch without an ad id is credited with no ad key", async () => {
      const first = incoming("1", at(0))
      state.messages = [first]
      state.touches = [{ ...touch("t1", at(0, -1000), "x"), adId: null }]

      await messageJob(first)

      expect(conversationFact("1")).toMatchObject({
        state: "attributed",
        adKey: null,
        referralEventId: "t1",
      })
    })

    test("a long range is read a page at a time and hands back a cursor until done", async () => {
      state.messages = Array.from({ length: RECOUNT_PAGE_SIZE }, (_, index) =>
        incoming(String(index + 1), at(0, index * 1000)),
      )

      const cursor = await recount(at(0, -1), at(1))

      expect(cursor).toEqual({
        createdAt: textOf(at(0, (RECOUNT_PAGE_SIZE - 1) * 1000)),
        id: String(RECOUNT_PAGE_SIZE),
      })
      expect(await recount(at(0, -1), at(1), cursor ?? undefined)).toBeNull()
    })
  })

  describe("recount reads", () => {
    test("a long dense range is cut into pages that each read at most 7 days", async () => {
      // One incoming message every 12 hours for 30 days.
      state.messages = Array.from({ length: 60 }, (_, index) =>
        incoming(String(index + 1), at(index / 2)),
      )
      let pages = 0
      let cursor: { createdAt: string; id: string } | null | undefined
      do {
        state.listCalls = []
        cursor = await recount(at(0, -1), at(31), cursor ?? undefined)
        pages += 1
        const bounds = (call: Record<string, unknown>) =>
          boundOf(call.createdThrough as { at: string }) -
          boundOf(call.createdAfter as { at: string })
        const windowReads = state.listCalls.filter(
          (call) => call.incomingOnly === false,
        )
        expect(windowReads.length).toBeGreaterThan(0)
        for (const call of windowReads) {
          expect(bounds(call)).toBeLessThanOrEqual(7 * DAY_MS * 1000 + 1)
        }
      } while (cursor)

      expect(pages).toBeGreaterThan(3)
      // Each message follows another within 7 days, so only the first starts.
      expect([...state.facts.keys()]).toEqual(["conversationStarted|1"])
    })
  })

  describe("phone", () => {
    test("every message with a phone number gets its own fact, organic ones kept", async () => {
      const first = incoming("1", at(0))
      const second = incoming("2", at(1))
      state.messages = [first, second]

      await messageJob(first, { phone: true })
      await messageJob(second, { conversationCandidate: false, phone: true })

      expect(phoneFact("1")).toMatchObject({ state: "organic" })
      expect(phoneFact("2")).toMatchObject({ state: "organic" })
      expect(conversationFact("2")).toBeUndefined()
    })

    test("a recount never creates a phone fact", async () => {
      const first = incoming("1", at(0))
      state.messages = [first]

      await recount(at(0, -1), at(7))

      expect(phoneFact("1")).toBeUndefined()
    })

    test("a recount credits the phone fact it already has to a late touch", async () => {
      const first = incoming("1", at(0))
      state.messages = [first]
      await messageJob(first, { phone: true })
      state.touches = [touch("t1", at(0, -1000), "ad-A")]

      await recount(at(0, -1000), at(7))

      expect(phoneFact("1")).toMatchObject({
        state: "attributed",
        adKey: "ad-A",
        revision: "2",
      })
    })
  })

  describe("activation and retention", () => {
    test("the first job records when counting started, later jobs do not write it again", async () => {
      const first = incoming("1", at(0))
      state.messages = [first]

      await messageJob(first)
      await messageJob(first)

      expect(state.countedSinceWrites).toBe(1)
    })

    test("a message older than the retention window gets no fact, in a live job or a recount", async () => {
      const old = incoming("1", new Date("2020-01-01T00:00:00.000Z"))
      state.messages = [old]

      await messageJob(old, { phone: true })
      await recountAll(
        new Date("2019-12-31T00:00:00.000Z"),
        new Date("2020-01-02T00:00:00.000Z"),
      )

      expect(state.facts.size).toBe(0)
    })
  })

  describe("retraction past retention", () => {
    test("a fact older than the retention window is left alone when its message is gone", async () => {
      const old = incoming("1", new Date("2020-01-01T00:00:00.000Z"))
      state.facts.set("conversationStarted|1", {
        outcomeType: "conversationStarted",
        outcomeKey: "1",
        outcomeOccurredAt: old.createdAt,
        state: "organic",
        revision: "1",
      })
      state.messages = []

      await messageJob(old)

      expect(conversationFact("1")).toMatchObject({
        state: "organic",
        revision: "1",
      })
    })
  })

  describe("fences", () => {
    test("a deleted contact gets no fact", async () => {
      state.contactLive = false
      const first = incoming("1", at(0))
      state.messages = [first]

      await messageJob(first, { phone: true })

      expect(state.facts.size).toBe(0)
    })

    test("a workspace being purged gets no fact", async () => {
      state.workspaceWritable = false
      const first = incoming("1", at(0))
      state.messages = [first]

      await messageJob(first, { phone: true })

      expect(state.facts.size).toBe(0)
    })

    test("the kill switch off does no work, for a message and for a recount", async () => {
      process.env.ADS_ATTRIBUTION_FACTS_ENABLED = "false"
      const first = incoming("1", at(0))
      state.messages = [first]

      await messageJob(first, { phone: true })
      const cursor = await recount(at(0, -1), at(7))

      expect(cursor).toBeNull()
      expect(state.facts.size).toBe(0)
      expect(state.listCalls).toHaveLength(0)
    })

    test("a message database that cannot be read fails the job, so it retries, and writes nothing", async () => {
      state.listFailure = new Error("shard down")
      const first = incoming("1", at(0))
      state.messages = [first]

      await expect(messageJob(first, { phone: true })).rejects.toThrow(
        "shard down",
      )
      await expect(recount(at(0, -1), at(7))).rejects.toThrow("shard down")

      expect(state.facts.size).toBe(0)
    })
  })
})
