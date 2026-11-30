import { describe, expect, test } from "vitest"
import {
  isMetaEchoOnlyWebhook,
  isMetaMessageEchoOnlyWebhook,
} from "../src/meta-webhook-echo"

const echo = { sender: { id: "page" }, message: { mid: "m.1", is_echo: true } }
const customer = { sender: { id: "user" }, message: { mid: "m.2", text: "hi" } }
const read = { sender: { id: "user" }, read: { watermark: 1 } }
const page = (...entry: Record<string, unknown>[]) => ({
  object: "page",
  entry,
})

describe("isMetaMessageEchoOnlyWebhook", () => {
  test.each([
    [
      "echoes across entries",
      page({ messaging: [echo] }, { messaging: [echo] }),
    ],
    ["a standby echo", page({ standby: [echo] })],
  ])("is true for %s", (_label, payload) => {
    expect(isMetaMessageEchoOnlyWebhook(payload)).toBe(true)
  })

  test.each([
    [
      "an echo batched with a customer message",
      page({ messaging: [echo, customer] }),
    ],
    ["an echo batched with a read receipt", page({ messaging: [echo, read] })],
    [
      "an echo entry next to an Instagram comment entry",
      page({ messaging: [echo] }, { field: "comments", value: { id: "c.1" } }),
    ],
    [
      "an echo entry next to a feed change",
      page({ messaging: [echo], changes: [{ field: "feed", value: {} }] }),
    ],
    ["an entry with no events", page({ id: "page" })],
    ["no entries", page()],
    ["a non-object entry", page("x" as unknown as Record<string, unknown>)],
    ["a non-object payload", "is_echo"],
    ["an unparseable body", undefined],
  ])("is false for %s", (_label, payload) => {
    expect(isMetaMessageEchoOnlyWebhook(payload)).toBe(false)
  })
})

describe("isMetaEchoOnlyWebhook", () => {
  test("uses the channel's own echo test for each item", () => {
    const isMarked = (item: unknown) =>
      typeof item === "object" && item !== null && "marked" in item
    expect(
      isMetaEchoOnlyWebhook(page({ messaging: [{ marked: 1 }] }), isMarked),
    ).toBe(true)
    expect(isMetaEchoOnlyWebhook(page({ messaging: [echo] }), isMarked)).toBe(
      false,
    )
  })
})
