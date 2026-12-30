import { describe, expect, test } from "vitest"
import {
  CONTACT_INFO_DISCOVERY,
  type ContactInfoDiscoveryState,
  type DiscoveryRow,
  initialDiscoveryState,
  readDiscoveryPage,
} from "../src/contact/contact-info-discovery"

const CUTOFF = new Date("2026-01-01T00:00:00.000Z")
const CEILING = new Date("2025-03-01T00:00:00.000Z")
const RECENT = new Date("2026-06-01T00:00:00.000Z")
const OLD = new Date("2025-06-01T00:00:00.000Z")
const BOTH_GAPS = { phoneNumber: true, email: true }
const PHONE_TEXT = "call me 0912 345 678"
const PHONE = "+84912345678"
const EMAIL_TEXT = "mail me at buyer@example.com"
const EMAIL = "buyer@example.com"

const row = (overrides: Partial<DiscoveryRow> = {}): DiscoveryRow => ({
  createdAt: RECENT,
  text: "hello there",
  fromCustomer: true,
  hasContent: true,
  ...overrides,
})
const fillers = (count: number, createdAt: Date | null): DiscoveryRow[] =>
  Array.from({ length: count }, () => row({ createdAt }))

const read = (
  rows: DiscoveryRow[],
  options: {
    state?: ContactInfoDiscoveryState
    ceiling?: Date | null
    gaps?: { phoneNumber: boolean; email: boolean }
  } = {},
) =>
  readDiscoveryPage({
    state: options.state ?? initialDiscoveryState(),
    rows,
    cutoff: CUTOFF,
    ceiling: options.ceiling,
    gaps: options.gaps ?? BOTH_GAPS,
    defaultCountry: "VN",
  })

describe("readDiscoveryPage — window boundary", () => {
  test("rows inside the window never open the boundary", () => {
    const { state, wantsMore } = read(fillers(150, RECENT))

    expect(state.pastWindow).toBe(false)
    expect(state.pagesPastWindow).toBe(0)
    expect(wantsMore).toBe(true)
  })

  test("an old row among the first 100 content rows does not open the boundary", () => {
    const { state } = read(fillers(100, OLD))

    expect(state.pastWindow).toBe(false)
  })

  test("the 101st content row, when older than the cutoff, opens it", () => {
    const { state } = read(fillers(101, OLD))

    expect(state.pastWindow).toBe(true)
    expect(state.contentRowsSeen).toBe(101)
  })

  test("the 101st row opens it even when the first 100 were recent", () => {
    const { state } = read([...fillers(100, RECENT), row({ createdAt: OLD })])

    expect(state.pastWindow).toBe(true)
  })

  test("a row exactly at the cutoff is inside the window", () => {
    const { state } = read([
      ...fillers(100, RECENT),
      row({ createdAt: CUTOFF }),
    ])

    expect(state.pastWindow).toBe(false)
  })

  test("the row count is cumulative across pages", () => {
    const first = read(fillers(60, OLD))
    const second = read(fillers(41, OLD), { state: first.state })

    expect(first.state.pastWindow).toBe(false)
    expect(second.state.pastWindow).toBe(true)
  })

  test("the boundary is sticky on later pages of recent rows", () => {
    const crossed = read(fillers(101, OLD))
    const next = read(fillers(3, RECENT), { state: crossed.state })

    expect(next.state.pastWindow).toBe(true)
  })

  test("undated rows count but never open the boundary", () => {
    const { state } = read(fillers(150, null))

    expect(state.contentRowsSeen).toBe(150)
    expect(state.pastWindow).toBe(false)
  })

  test("rows without content are ignored: not counted, not read", () => {
    const { state, newlyFound } = read([
      row({ hasContent: false, text: PHONE_TEXT }),
      ...fillers(100, OLD),
    ])

    expect(state.contentRowsSeen).toBe(100)
    expect(state.pastWindow).toBe(false)
    expect(newlyFound).toEqual({})
  })
})

describe("readDiscoveryPage — ceiling", () => {
  test("a row at or before the ceiling opens the boundary and is not read", () => {
    const { state, newlyFound } = read(
      [row({ createdAt: CEILING, text: PHONE_TEXT })],
      { ceiling: CEILING },
    )

    expect(state.pastWindow).toBe(true)
    expect(newlyFound).toEqual({})
  })

  test("a row after the ceiling is read and does not open the boundary", () => {
    const { state, newlyFound } = read(
      [row({ createdAt: new Date(CEILING.getTime() + 1), text: PHONE_TEXT })],
      { ceiling: CEILING },
    )

    expect(state.pastWindow).toBe(false)
    expect(newlyFound).toEqual({ phoneNumber: PHONE })
  })

  test("a ceiling row counts toward the 100 newest content rows", () => {
    const { state } = read([...fillers(100, RECENT), row({ createdAt: OLD })], {
      ceiling: CEILING,
    })

    expect(state.contentRowsSeen).toBe(101)
  })

  test("a null ceiling is no ceiling", () => {
    const { state } = read([row({ createdAt: CEILING })], { ceiling: null })

    expect(state.pastWindow).toBe(false)
  })
})

describe("readDiscoveryPage — pages past the window", () => {
  test("the crossing page is past-window page 1", () => {
    const { state } = read(fillers(101, OLD))

    expect(state.pagesPastWindow).toBe(1)
  })

  test("wants more through page 9, stops at page 10", () => {
    let state = read(fillers(101, OLD)).state
    let wantsMore = true
    for (let page = 2; page <= CONTACT_INFO_DISCOVERY.pagesPastWindow; page++) {
      expect(wantsMore).toBe(true)
      ;({ state, wantsMore } = read([row({ createdAt: OLD })], { state }))
    }

    expect(state.pagesPastWindow).toBe(10)
    expect(wantsMore).toBe(false)
  })

  test("after the budget is used, further pages read nothing and change nothing", () => {
    const exhausted: ContactInfoDiscoveryState = {
      contentRowsSeen: 500,
      pastWindow: true,
      pagesPastWindow: CONTACT_INFO_DISCOVERY.pagesPastWindow,
      found: {},
    }

    const result = read([row({ createdAt: OLD, text: PHONE_TEXT })], {
      state: exhausted,
    })

    expect(result.newlyFound).toEqual({})
    expect(result.state).toEqual(exhausted)
    expect(result.wantsMore).toBe(false)
  })

  test("an empty page still counts as a page", () => {
    const crossed = read(fillers(101, OLD))
    const { state } = read([], { state: crossed.state })

    expect(state.pagesPastWindow).toBe(2)
  })

  test("an empty page before the boundary changes nothing", () => {
    const { state, wantsMore } = read([])

    expect(state).toEqual(initialDiscoveryState())
    expect(wantsMore).toBe(true)
  })

  test("finding both fields inside the window keeps wanting more", () => {
    const { wantsMore } = read([
      row({ text: PHONE_TEXT }),
      row({ text: EMAIL_TEXT }),
    ])

    expect(wantsMore).toBe(true)
  })

  test("finding both fields past the window stops", () => {
    const { wantsMore } = read([
      ...fillers(100, OLD),
      row({ createdAt: OLD, text: `${PHONE_TEXT} ${EMAIL_TEXT}` }),
    ])

    expect(wantsMore).toBe(false)
  })

  test("with one field found, past the window it keeps going until the budget", () => {
    const { wantsMore } = read([
      ...fillers(100, OLD),
      row({ createdAt: OLD, text: PHONE_TEXT }),
    ])

    expect(wantsMore).toBe(true)
  })

  test("only the missing field decides: no email gap and a phone found stops", () => {
    const { wantsMore } = read(
      [...fillers(100, OLD), row({ createdAt: OLD, text: PHONE_TEXT })],
      { gaps: { phoneNumber: true, email: false } },
    )

    expect(wantsMore).toBe(false)
  })
})

describe("readDiscoveryPage — extraction", () => {
  test("finds a phone and an email in customer rows", () => {
    const { newlyFound, state } = read([
      row({ text: PHONE_TEXT }),
      row({ text: EMAIL_TEXT }),
    ])

    expect(newlyFound).toEqual({ phoneNumber: PHONE, email: EMAIL })
    expect(state.found).toEqual({ phoneNumber: PHONE, email: EMAIL })
  })

  test("the newest customer value on a page wins (rows are newest first)", () => {
    const { newlyFound } = read([
      row({ text: "new 0912 345 678" }),
      row({ text: "old 0987 654 321" }),
    ])

    expect(newlyFound.phoneNumber).toBe("+84912345678")
  })

  test("a value found on an earlier page is not replaced by a later page", () => {
    const first = read([row({ text: PHONE_TEXT })])
    const second = read([row({ text: "other 0987 654 321" })], {
      state: first.state,
    })

    expect(second.newlyFound).toEqual({})
    expect(second.state.found.phoneNumber).toBe(PHONE)
  })

  test("a later page reports only the field it newly found", () => {
    const first = read([row({ text: PHONE_TEXT })])
    const second = read([row({ text: EMAIL_TEXT })], { state: first.state })

    expect(second.newlyFound).toEqual({ email: EMAIL })
    expect(second.state.found).toEqual({ phoneNumber: PHONE, email: EMAIL })
  })

  test("rows from the business or an unknown author are ignored", () => {
    const { newlyFound } = read([
      row({ text: PHONE_TEXT, fromCustomer: false }),
      row({ text: EMAIL_TEXT, fromCustomer: false }),
    ])

    expect(newlyFound).toEqual({})
  })

  test("a field that is not a gap is not read", () => {
    const { newlyFound } = read(
      [row({ text: `${PHONE_TEXT} ${EMAIL_TEXT}` })],
      { gaps: { phoneNumber: false, email: true } },
    )

    expect(newlyFound).toEqual({ email: EMAIL })
  })

  test("no gap at all reads nothing", () => {
    const { newlyFound } = read([row({ text: PHONE_TEXT })], {
      gaps: { phoneNumber: false, email: false },
    })

    expect(newlyFound).toEqual({})
  })

  test("text that is null or too short is skipped", () => {
    const { newlyFound } = read([
      row({ text: null }),
      row({ text: "0912" }),
      row({ text: "" }),
    ])

    expect(newlyFound).toEqual({})
  })

  test("undated rows are read", () => {
    const { newlyFound } = read([row({ createdAt: null, text: PHONE_TEXT })])

    expect(newlyFound).toEqual({ phoneNumber: PHONE })
  })

  test("a local number is read with the workspace country, not a fixed one", () => {
    const result = readDiscoveryPage({
      state: initialDiscoveryState(),
      rows: [row({ text: "my number is (415) 555-2671" })],
      cutoff: CUTOFF,
      gaps: BOTH_GAPS,
      defaultCountry: "US",
    })

    expect(result.newlyFound.phoneNumber).toBe("+14155552671")
  })

  test("does not mutate the state it was given", () => {
    const state = initialDiscoveryState()
    const snapshot = structuredClone(state)

    read([row({ text: PHONE_TEXT }), ...fillers(101, OLD)], { state })

    expect(state).toEqual(snapshot)
  })

  test("the state survives JSON serialization between jobs", () => {
    const first = read([row({ text: PHONE_TEXT })])
    const restored = JSON.parse(JSON.stringify(first.state))
    const second = read([row({ text: EMAIL_TEXT })], { state: restored })

    expect(second.state.found).toEqual({ phoneNumber: PHONE, email: EMAIL })
  })
})
