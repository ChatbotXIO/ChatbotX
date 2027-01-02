import { beforeEach, describe, expect, test, vi } from "vitest"

// Pins what `fetchConvMessages` stores and reads for contact discovery: the
// 100-row / cutoff / ceiling storage rule, the page budget past the window and
// the early stop. Only the Graph call is mocked; the policy and extraction are the real ones.

const { mockListMessages } = vi.hoisted(() => ({ mockListMessages: vi.fn() }))
vi.mock("@chatbotx.io/integration-messenger/apis/sync", () => ({
  listMessages: mockListMessages,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

import { fetchConvMessages } from "../src/integration/handlers/coexist/messenger-helpers"

const PAGE_ID = "page-1"
const CUTOFF = new Date("2026-01-01T00:00:00.000Z")
const RECENT = "2026-06-01T00:00:00.000Z"
const OLD = "2025-06-01T00:00:00.000Z"
const PHONE_TEXT = "call me 0912 345 678"
const PHONE = "+84912345678"
const EMAIL_TEXT = "mail me at buyer@example.com"
const EMAIL = "buyer@example.com"

type Row = {
  id: string
  message: string
  from: { id: string }
  created_time?: string
}

let rowCounter = 0
const customer = (message: string, created_time?: string): Row => ({
  id: `m_${rowCounter++}`,
  message,
  from: { id: "psid-1" },
  ...(created_time ? { created_time } : {}),
})
const pageReply = (message: string, created_time: string): Row => ({
  id: `m_${rowCounter++}`,
  message,
  from: { id: PAGE_ID },
  created_time,
})
const fillers = (count: number, created_time?: string): Row[] =>
  Array.from({ length: count }, () => customer("hello there", created_time))

const returnPages = (pages: Row[][], endless = false) => {
  mockListMessages.mockImplementation(({ after }: { after?: string }) => {
    const index = after ? Number(after) : 0
    const last = index >= pages.length - 1
    return Promise.resolve({
      data: pages[Math.min(index, pages.length - 1)],
      after: last && !endless ? undefined : String(index + 1),
      bucUsage: null,
    })
  })
}

const run = async (overrides: { ceiling?: Date | null; maxPages?: number }) => {
  const stored: string[] = []
  const result = await fetchConvMessages({
    conversationId: "conv-1",
    accessToken: "token",
    cutoff: CUTOFF,
    ceiling: overrides.ceiling ?? null,
    pageId: PAGE_ID,
    defaultCountry: "VN",
    applyBucThrottle: () => undefined,
    respectPause: () => Promise.resolve(),
    maxPages: overrides.maxPages,
    onPage: (messages) => {
      stored.push(...messages.map((message) => message.sourceId))
      return Promise.resolve()
    },
  })
  return {
    stored,
    discovered: result.discovered,
    reads: mockListMessages.mock.calls.length,
  }
}

describe("fetchConvMessages — discovery parity", () => {
  beforeEach(() => {
    mockListMessages.mockReset()
    rowCounter = 0
  })

  test("a mixed page stores the Page's reply but reads only the customer's rows", async () => {
    const rows = [
      pageReply("Hotline 0901 234 568", RECENT),
      customer(PHONE_TEXT, RECENT),
      customer(EMAIL_TEXT, OLD),
    ]
    returnPages([rows])

    const { stored, discovered, reads } = await run({})

    expect(stored).toEqual(rows.map((row) => row.id))
    expect(discovered).toEqual({ phoneNumber: PHONE, email: EMAIL })
    expect(reads).toBe(1)
  })

  test("the newest customer value on a page wins", async () => {
    returnPages([
      [
        customer("first 0912 345 678", RECENT),
        customer("older 0987 654 321", RECENT),
      ],
    ])

    const { discovered } = await run({})

    expect(discovered.phoneNumber).toBe("+84912345678")
  })

  test("the 101st older row is read but not stored; the 100th is stored", async () => {
    const rows = [...fillers(100, OLD), customer(PHONE_TEXT, OLD)]
    returnPages([rows])

    const { stored, discovered } = await run({})

    expect(stored).toEqual(rows.slice(0, 100).map((row) => row.id))
    expect(discovered.phoneNumber).toBe(PHONE)
  })

  test("a row exactly at the cutoff is stored after row 100; one millisecond older is not", async () => {
    const atCutoff = customer("exactly now", CUTOFF.toISOString())
    const justOlder = customer(
      "just older",
      new Date(CUTOFF.getTime() - 1).toISOString(),
    )
    returnPages([[...fillers(100, RECENT), atCutoff, justOlder]])

    const { stored } = await run({})

    expect(stored).toContain(atCutoff.id)
    expect(stored).not.toContain(justOlder.id)
  })

  test("rows at or before the ceiling are neither stored nor read, and open the discovery budget", async () => {
    const atCeiling = customer(PHONE_TEXT, RECENT)
    const fresh = customer("fresh message", "2026-07-01T00:00:00.000Z")
    returnPages([[fresh, atCeiling]], true)

    const { stored, discovered, reads } = await run({
      ceiling: new Date(RECENT),
    })

    // The endless mock repeats the page, so compare the set of stored ids.
    expect([...new Set(stored)]).toEqual([fresh.id])
    expect(discovered).toEqual({})
    expect(reads).toBe(10)
  })

  test("a row without a date is stored and read, and never opens the budget", async () => {
    const undated = customer(PHONE_TEXT)
    returnPages([[undated, ...fillers(150)]], true)

    const { stored, discovered, reads } = await run({ maxPages: 15 })

    expect(stored).toContain(undated.id)
    expect(stored).toHaveLength(151 * 15)
    expect(discovered.phoneNumber).toBe(PHONE)
    expect(reads).toBe(15)
  })

  test("the page that crosses the window is discovery page 1: reads stop at 10, not 11", async () => {
    returnPages([fillers(101, OLD)], true)

    const { reads } = await run({})

    expect(reads).toBe(10)
  })

  test("pages are read one by one until the discovery budget while nothing is found", async () => {
    returnPages([fillers(30, RECENT), fillers(101, OLD)], true)

    const { reads } = await run({})

    expect(reads).toBe(2 + 9)
  })

  test("stops early past the window once both fields are found", async () => {
    returnPages(
      [
        fillers(101, OLD),
        [customer(PHONE_TEXT, OLD)],
        [customer(EMAIL_TEXT, OLD)],
        fillers(5, OLD),
      ],
      true,
    )

    const { discovered, reads } = await run({})

    expect(discovered).toEqual({ phoneNumber: PHONE, email: EMAIL })
    expect(reads).toBe(3)
  })

  test("finding both inside the window does not stop the walk", async () => {
    returnPages([
      [customer(PHONE_TEXT, RECENT), customer(EMAIL_TEXT, RECENT)],
      fillers(3, RECENT),
      fillers(3, RECENT),
    ])

    const { reads } = await run({})

    expect(reads).toBe(3)
  })

  test("a page cap stops the walk before the discovery budget", async () => {
    returnPages([fillers(101, OLD)], true)

    const { reads } = await run({ maxPages: 3 })

    expect(reads).toBe(3)
  })
})
