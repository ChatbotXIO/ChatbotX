import { describe, expect, test } from "vitest"
import {
  COMPOSER_TAG_COLLAPSED_MAX_PX,
  chunkBottomUp,
  composerTagColumns,
  isClippedBy,
  isTagShownApplied,
  nextTagPageParam,
  resolveComposerTagDisabledReason,
} from "@/features/messages/lib/composer-tag-grid"

describe("resolveComposerTagDisabledReason", () => {
  const base = { contactId: "c1", isBlocked: false, contactUnavailable: false }

  test("is null when the grid can change tags", () => {
    expect(resolveComposerTagDisabledReason(base)).toBeNull()
  })

  test.each([
    [{ contactId: null }, "noContact"],
    [{ isBlocked: true }, "blocked"],
    [{ contactUnavailable: true }, "noAccess"],
    [{ contactId: null, isBlocked: true }, "noContact"],
  ] as const)("%j -> %s", (patch, reason) => {
    expect(resolveComposerTagDisabledReason({ ...base, ...patch })).toBe(reason)
  })
})

describe("nextTagPageParam", () => {
  test("asks for the next page until pageCount is reached", () => {
    expect(nextTagPageParam({ pageCount: 3 }, [1])).toBe(2)
    expect(nextTagPageParam({ pageCount: 3 }, [1, 2])).toBe(3)
    expect(nextTagPageParam({ pageCount: 3 }, [1, 2, 3])).toBeUndefined()
  })
})

describe("isTagShownApplied", () => {
  test("an unsettled intent beats the last read", () => {
    expect(
      isTagShownApplied({
        applied: true,
        tagId: "t1",
        unsettled: new Map([["t1", "remove"]]),
      }),
    ).toBe(false)
    expect(
      isTagShownApplied({
        applied: false,
        tagId: "t2",
        unsettled: new Map([["t2", "add"]]),
      }),
    ).toBe(true)
    expect(
      isTagShownApplied({ applied: true, tagId: "t1", unsettled: new Map() }),
    ).toBe(true)
    expect(
      isTagShownApplied({ applied: false, tagId: "t1", unsettled: new Map() }),
    ).toBe(false)
  })
})

describe("composerTagColumns", () => {
  test.each([
    [0, 1],
    [87, 1],
    [88, 1],
    [264, 3],
    [879, 9],
    [880, 10],
    [4000, 10],
  ])("a %ipx container fits %i cells", (width, columns) => {
    expect(composerTagColumns(width)).toBe(columns)
  })
})

describe("chunkBottomUp", () => {
  const range = (count: number) => Array.from({ length: count }, (_, i) => i)

  test("the first row holds the first tags; the short remainder (last tags) comes last, drawn on top", () => {
    const rows = chunkBottomUp(range(23), 10)
    expect(rows.map((row) => row.length)).toEqual([10, 10, 3])
    expect(rows[0]).toEqual(range(10))
    expect(rows[2]).toEqual([20, 21, 22])
  })

  test("has no short row when the count divides evenly", () => {
    expect(chunkBottomUp(range(20), 10).map((row) => row.length)).toEqual([
      10, 10,
    ])
  })

  test("one short row when fewer tags than columns", () => {
    expect(chunkBottomUp(range(4), 10)).toEqual([[0, 1, 2, 3]])
  })

  test("no tags, no rows; a non-positive column count means one per row", () => {
    expect(chunkBottomUp([], 5)).toEqual([])
    expect(chunkBottomUp(range(3), 0)).toEqual([[0], [1], [2]])
  })
})

describe("isClippedBy", () => {
  const box = { top: 100, bottom: 168 } as DOMRect

  test("a cell inside the box is not clipped", () => {
    expect(isClippedBy({ top: 146, bottom: 166 } as DOMRect, box)).toBe(false)
  })

  test("a cell above the box (a later row of the bottom-up grid) is clipped", () => {
    expect(isClippedBy({ top: 78, bottom: 98 } as DOMRect, box)).toBe(true)
  })

  test("a cell below the box is clipped", () => {
    expect(isClippedBy({ top: 160, bottom: 180 } as DOMRect, box)).toBe(true)
  })
})

describe("COMPOSER_TAG_COLLAPSED_MAX_PX", () => {
  test("is three 20px rows, two 2px gaps and the panel's 2px padding on each side", () => {
    expect(COMPOSER_TAG_COLLAPSED_MAX_PX).toBe(68)
  })
})
