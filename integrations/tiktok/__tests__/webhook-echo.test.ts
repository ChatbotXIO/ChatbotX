import { describe, expect, test } from "vitest"
import { tiktokWebhookEcho } from "../src/lib/webhook-echo"

describe("tiktokWebhookEcho", () => {
  test("treats im_send_msg as an echo", () => {
    const raw = JSON.stringify({ event: "im_send_msg", user_openid: "u" })
    expect(tiktokWebhookEcho.markers.some((m) => raw.includes(m))).toBe(true)
    expect(tiktokWebhookEcho.isEchoOnly(JSON.parse(raw))).toBe(true)
  })

  test.each([
    ["a customer message", { event: "im_receive_msg" }],
    ["a comment", { event: "comment.update" }],
  ])("keeps %s", (_label, payload) => {
    expect(tiktokWebhookEcho.isEchoOnly(payload)).toBe(false)
  })
})
