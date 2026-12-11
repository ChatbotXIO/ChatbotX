import { describe, expect, test } from "vitest"
import {
  decodeInboxCursor,
  encodeInboxCursor,
} from "@/features/conversations/lib/inbox-cursor"

const encode = (cursor: Record<string, unknown>) =>
  Buffer.from(JSON.stringify(cursor)).toString("base64")

const AT = "2026-11-08T04:19:40.433Z"

describe("recentActivity cursor", () => {
  test("keeps the wire format that existed before orders, byte for byte", () => {
    const cursor = {
      order: "recentActivity" as const,
      sortAt: new Date(AT),
      id: "100",
    }

    expect(encodeInboxCursor(cursor)).toBe(
      encode({ lastActivityAt: AT, id: "100" }),
    )
  })

  test("decodes a cursor written before orders existed", () => {
    expect(
      decodeInboxCursor(
        encode({ lastActivityAt: AT, id: "100" }),
        "recentActivity",
      ),
    ).toEqual({ order: "recentActivity", sortAt: new Date(AT), id: "100" })
  })

  test("decodes the cursor of a conversation that never had activity", () => {
    expect(
      decodeInboxCursor(
        encode({ lastActivityAt: null, id: "7" }),
        "recentActivity",
      ),
    ).toEqual({ order: "recentActivity", sortAt: null, id: "7" })
  })
})

describe("waitingLongest cursor", () => {
  test("round-trips and names its order", () => {
    const cursor = {
      order: "waitingLongest" as const,
      sortAt: new Date(AT),
      id: "9",
    }
    const encoded = encodeInboxCursor(cursor)

    expect(encoded).toBe(
      encode({ order: "waitingLongest", contactRepliedAt: AT, id: "9" }),
    )
    expect(decodeInboxCursor(encoded, "waitingLongest")).toEqual(cursor)
  })

  test("rejects a null time: an unreplied row always has one", () => {
    expect(
      decodeInboxCursor(
        encode({ order: "waitingLongest", contactRepliedAt: null, id: "9" }),
        "waitingLongest",
      ),
    ).toBeNull()
  })
})

describe("a cursor issued for another order", () => {
  test("is rejected in both directions", () => {
    const recent = encode({ lastActivityAt: AT, id: "1" })
    const waiting = encode({
      order: "waitingLongest",
      contactRepliedAt: AT,
      id: "1",
    })

    expect(decodeInboxCursor(recent, "waitingLongest")).toBeNull()
    expect(decodeInboxCursor(waiting, "recentActivity")).toBeNull()
  })
})

describe("a malformed cursor", () => {
  test.each([
    ["not base64 JSON", "%%%"],
    ["a cursor without an id", encode({ lastActivityAt: null })],
    ["a time that is not a date", encode({ lastActivityAt: "soon", id: "1" })],
    [
      "a time outside the range Postgres accepts",
      encode({ lastActivityAt: "+010000-01-01T00:00:00.000Z", id: "1" }),
    ],
    ["a non-numeric id", encode({ lastActivityAt: AT, id: "abc" })],
  ])("is rejected: %s", (_label, cursor) => {
    expect(decodeInboxCursor(cursor, "recentActivity")).toBeNull()
  })
})

describe("an id too long for a bigint column", () => {
  const oversized = "9".repeat(19)

  test("is rejected under both orders, not left to the database", () => {
    expect(
      decodeInboxCursor(
        encode({ lastActivityAt: AT, id: oversized }),
        "recentActivity",
      ),
    ).toBeNull()
    expect(
      decodeInboxCursor(
        encode({
          order: "waitingLongest",
          contactRepliedAt: AT,
          id: oversized,
        }),
        "waitingLongest",
      ),
    ).toBeNull()
  })

  test("still accepts the largest 18-digit id", () => {
    expect(
      decodeInboxCursor(
        encode({ lastActivityAt: AT, id: "9".repeat(18) }),
        "recentActivity",
      ),
    ).toMatchObject({ id: "9".repeat(18) })
  })
})
