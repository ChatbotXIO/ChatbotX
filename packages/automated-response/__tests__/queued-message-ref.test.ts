import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockWarn } = vi.hoisted(() => ({ mockWarn: vi.fn() }))

vi.mock("../src/lib/logger", () => ({ logger: { warn: mockWarn } }))

const { parseQueuedMessageEntries } = await import("../src/queued-message-ref")

describe("parseQueuedMessageEntries", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("a numeric string is a legacy id", () => {
    expect(parseQueuedMessageEntries(["111", "222"])).toEqual({
      orderedIds: ["111", "222"],
      legacyIds: ["111", "222"],
      refs: [],
    })
  })

  test("an object with an ISO date is a ref; a +07:00 offset keeps the instant", () => {
    const { refs, orderedIds } = parseQueuedMessageEntries([
      { id: "111", createdAt: "2026-12-04T17:00:00.123+07:00" },
    ])

    expect(orderedIds).toEqual(["111"])
    expect(refs).toHaveLength(1)
    expect(refs[0]?.id).toBe("111")
    expect(refs[0]?.createdAt.toISOString()).toBe("2026-12-04T10:00:00.123Z")
  })

  test("orderedIds keeps list order across both formats, duplicates included", () => {
    const entries = parseQueuedMessageEntries([
      "1",
      { id: "2", createdAt: "2026-12-04T10:00:00.000Z" },
      "1",
    ])

    expect(entries.orderedIds).toEqual(["1", "2", "1"])
    expect(entries.legacyIds).toEqual(["1", "1"])
    expect(entries.refs.map((ref) => ref.id)).toEqual(["2"])
  })

  test.each([
    ["an invalid date", { id: "1", createdAt: "not-a-date" }],
    [
      "a non-numeric object id",
      { id: "abc", createdAt: "2026-12-04T10:00:00Z" },
    ],
    ["a missing createdAt", { id: "1" }],
    ["a missing id", { createdAt: "2026-12-04T10:00:00Z" }],
    ["a non-numeric legacy id", "abc"],
    ["null", null],
    ["a number", 5],
  ])("skips %s and logs it", (_name, entry) => {
    expect(parseQueuedMessageEntries([entry])).toEqual({
      orderedIds: [],
      legacyIds: [],
      refs: [],
    })
    expect(mockWarn).toHaveBeenCalledTimes(1)
  })

  test("a skipped entry does not stop the entries after it", () => {
    expect(parseQueuedMessageEntries(["abc", "7"]).orderedIds).toEqual(["7"])
  })

  test("the log of a skipped entry never contains its content", () => {
    parseQueuedMessageEntries([
      { id: "abc", createdAt: "2026-12-04T10:00:00Z", token: "s3cret-token" },
      "s3cret-legacy",
    ])

    expect(mockWarn).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(mockWarn.mock.calls)).not.toContain("s3cret")
  })
})
