import { describe, expect, test } from "vitest"
import { zaloWebhookEcho } from "../src/lib/webhook-echo"

describe("zaloWebhookEcho", () => {
  test("treats an oa_send_* event as an echo", () => {
    const raw = JSON.stringify({
      event_name: "oa_send_text",
      message: { msg_id: "1" },
    })
    expect(zaloWebhookEcho.markers.some((m) => raw.includes(m))).toBe(true)
    expect(zaloWebhookEcho.isEchoOnly(JSON.parse(raw))).toBe(true)
  })

  test.each([
    ["a user_send_* event", { event_name: "user_send_text" }],
    [
      "a customer message carrying another channel's echo fields",
      {
        event_name: "user_send_text",
        entry: [{ messaging: [{ message: { is_echo: true } }] }],
      },
    ],
    ["a payload without event_name", { message: { text: "oa_send" } }],
  ])("keeps %s", (_label, payload) => {
    expect(zaloWebhookEcho.isEchoOnly(payload)).toBe(false)
  })
})
