import { describe, expect, test } from "vitest"
import {
  type CanonicalRequest,
  computeCallerRequestHashes,
  computeRequestHashes,
  deriveEventId,
  isSameRequestHash,
  REQUEST_HASH_VERSION,
} from "../src/meta-conversions/request-hash"

const base: CanonicalRequest = {
  channel: "messenger",
  resourceId: "9",
  eventName: "Purchase",
  actionSource: "physical_store",
  explicitOccurredAt: new Date("2026-12-01T10:00:00.000Z"),
  value: "19.90",
  currency: "USD",
  orderId: "A-1",
  contactInboxId: null,
  userData: { em: ["b", "a"], ph: ["p"] },
  contentIds: ["y", "x"],
  contents: [
    { id: "y", quantity: 2, itemPrice: 5 },
    { id: "x", quantity: 1, itemPrice: 9.9 },
  ],
}

const hashOf = async (request: CanonicalRequest) =>
  (await computeRequestHashes(request)).current

describe("computeRequestHashes", () => {
  test("is versioned, and the same request hashes the same", async () => {
    const hash = await hashOf(base)
    expect(hash.startsWith(`v${REQUEST_HASH_VERSION}:`)).toBe(true)
    expect(await hashOf({ ...base })).toBe(hash)
  })

  test("ignores the order of hashed identifiers and content ids, and trailing zeros of the amount", async () => {
    const hash = await hashOf(base)
    expect(
      await hashOf({
        ...base,
        userData: { ph: ["p"], em: ["a", "b"] },
        contentIds: ["x", "y"],
        value: "19.9",
      }),
    ).toBe(hash)
  })

  test("ignores a server-chosen time: only an explicit occurredAt is hashed", async () => {
    const noTime = { ...base, explicitOccurredAt: null }
    expect(await hashOf(noTime)).toBe(await hashOf(noTime))
    expect(await hashOf(noTime)).not.toBe(await hashOf(base))
  })

  test.each([
    [
      "event time",
      { explicitOccurredAt: new Date("2026-12-01T10:00:01.000Z") },
    ],
    ["action source", { actionSource: "business_messaging" }],
    ["items", { contentIds: ["x"] }],
    [
      "line quantity",
      {
        contents: [
          { id: "y", quantity: 3, itemPrice: 5 },
          { id: "x", quantity: 1, itemPrice: 9.9 },
        ],
      },
    ],
    [
      "line price",
      {
        contents: [
          { id: "y", quantity: 2, itemPrice: 6 },
          { id: "x", quantity: 1, itemPrice: 9.9 },
        ],
      },
    ],
    ["having lines at all", { contents: null }],
    ["destination resource", { resourceId: "10" }],
    ["destination channel", { channel: "instagram" }],
    ["customer identity", { userData: { em: ["other"] } }],
    ["chat conversation", { contactInboxId: "55" }],
    ["event name", { eventName: "Lead" }],
    ["amount", { value: "20" }],
    ["currency", { currency: "EUR" }],
    ["order id", { orderId: "A-2" }],
  ] satisfies [
    string,
    Partial<CanonicalRequest>,
  ][])("a different %s is a different request", async (_label, change) => {
    expect(await hashOf({ ...base, ...change })).not.toBe(await hashOf(base))
  })
})

describe("isSameRequestHash", () => {
  test("a stored hash is compared with the request's hash of the same version", async () => {
    const hashes = await computeRequestHashes(base)
    expect(isSameRequestHash(hashes.current, hashes)).toBe(true)
    const other = await computeRequestHashes({ ...base, value: "99" })
    expect(isSameRequestHash(other.current, hashes)).toBe(false)
  })

  test("a row stored with the version-1 hash (before lines were hashed) compares by its own fields", async () => {
    const stored = (await computeRequestHashes(base)).byVersion.v1 ?? ""
    const sameFieldsOtherLines = await computeRequestHashes({
      ...base,
      contents: [{ id: "z", quantity: 9, itemPrice: 1 }],
    })
    const otherFields = await computeRequestHashes({ ...base, value: "99" })

    expect(stored.startsWith("v1:")).toBe(true)
    expect(isSameRequestHash(stored, sameFieldsOtherLines)).toBe(true)
    expect(isSameRequestHash(stored, otherFields)).toBe(false)
  })

  test("no hash, or a version this code does not know, never conflicts", async () => {
    const hashes = await computeRequestHashes(base)
    expect(isSameRequestHash(null, hashes)).toBe(true)
    expect(isSameRequestHash("v0:aa", hashes)).toBe(true)
  })

  test("an offline request as the caller sent it and an import row as resolved are not comparable, so neither conflicts with the other", async () => {
    const caller = await computeCallerRequestHashes({
      channel: "messenger",
      resourceId: "9",
      event: "purchase",
      customName: null,
      explicitOccurredAt: null,
      value: "19.90",
      currency: "USD",
      orderNumber: null,
      externalOrderId: "A-1",
      products: null,
      contact: null,
      userData: { em: ["a"] },
    })
    const resolved = await computeRequestHashes(base)

    expect(caller.current.startsWith("c2:")).toBe(true)
    expect(isSameRequestHash(caller.current, resolved)).toBe(true)
    expect(isSameRequestHash(resolved.current, caller)).toBe(true)
  })

  test("a caller's request still conflicts with another caller's request of the same key", async () => {
    const request = {
      channel: "messenger",
      resourceId: "9",
      event: "purchase",
      customName: null,
      explicitOccurredAt: null,
      value: "19.90",
      currency: "USD",
      orderNumber: null,
      externalOrderId: "A-1",
      products: null,
      contact: null,
      userData: null,
    }
    const stored = await computeCallerRequestHashes(request)
    const other = await computeCallerRequestHashes({ ...request, value: "20" })

    expect(isSameRequestHash(stored.current, stored)).toBe(true)
    expect(isSameRequestHash(stored.current, other)).toBe(false)
  })

  test("the current hash carries the current version", async () => {
    expect(
      (await computeRequestHashes(base)).current.startsWith(
        `v${REQUEST_HASH_VERSION}:`,
      ),
    ).toBe(true)
  })
})

describe("deriveEventId", () => {
  const order = { resourceId: "9", eventKey: "purchase:Purchase" }

  test("an explicit eventId is the key", async () => {
    expect(
      await deriveEventId({
        ...order,
        explicitEventId: "mine",
        orderIdentifier: "order:5",
      }),
    ).toEqual({ eventId: "mine", deduplicated: true })
  })

  test("an order identifier derives one key per destination and event, never from a time", async () => {
    const first = await deriveEventId({ ...order, orderIdentifier: "order:5" })
    expect(first.deduplicated).toBe(true)
    expect(
      await deriveEventId({ ...order, orderIdentifier: "order:5" }),
    ).toEqual(first)
    const otherDestination = await deriveEventId({
      ...order,
      resourceId: "10",
      orderIdentifier: "order:5",
    })
    const otherEvent = await deriveEventId({
      ...order,
      eventKey: "lead:Lead",
      orderIdentifier: "order:5",
    })
    const external = await deriveEventId({
      ...order,
      orderIdentifier: "external:5",
    })
    expect(
      new Set([
        first.eventId,
        otherDestination.eventId,
        otherEvent.eventId,
        external.eventId,
      ]).size,
    ).toBe(4)
  })

  test("with neither, a fresh id is generated and a retry is not deduplicated", async () => {
    const a = await deriveEventId(order)
    const b = await deriveEventId(order)
    expect(a.deduplicated).toBe(false)
    expect(a.eventId).not.toBe(b.eventId)
  })
})
