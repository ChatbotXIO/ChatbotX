import { describe, expect, test } from "vitest"
import { messengerWebhookEcho } from "../src/lib/echo"

// Real wire shape: marketing events are `messaging[]` items with a `field`.
const marketing = (field: string) => ({
  app_id: 170_005_996_917_513,
  field,
  message_id: "120254191797760183",
  page_id: 121_670_690_872_419,
  timestamp: 1_792_538_896_051,
})
const pageEcho = {
  sender: { id: "page" },
  message: { mid: "m.1", is_echo: true },
}
const body = (...messaging: unknown[]) =>
  JSON.stringify({ object: "page", entry: [{ id: "page", messaging }] })

describe("messengerWebhookEcho", () => {
  test.each([
    ["a page message echo", body(pageEcho)],
    ["a marketing message echo", body(marketing("marketing_message_echoes"))],
    ["both echo kinds", body(pageEcho, marketing("marketing_message_echoes"))],
  ])("treats %s as echo-only", (_label, raw) => {
    expect(messengerWebhookEcho.markers.some((m) => raw.includes(m))).toBe(true)
    expect(messengerWebhookEcho.isEchoOnly(JSON.parse(raw))).toBe(true)
  })

  test("keeps a marketing echo batched with a marketing delivery", () => {
    const raw = body(
      marketing("marketing_message_echoes"),
      marketing("marketing_message_deliveries"),
    )
    expect(messengerWebhookEcho.isEchoOnly(JSON.parse(raw))).toBe(false)
  })
})
