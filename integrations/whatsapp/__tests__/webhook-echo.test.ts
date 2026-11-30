import { describe, expect, test } from "vitest"
import { whatsappWebhookEcho } from "../src/lib/webhook-echo"

const metadata = { phone_number_id: "phone-1" }
const echoItem = { id: "wamid.e", to: "15550000000", type: "text" }
const body = (...changes: unknown[]) =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: "waba-1", changes }],
  })
const smbEchoes = {
  field: "smb_message_echoes",
  value: { metadata, message_echoes: [echoItem] },
}
const standby = (part: Record<string, unknown>) => ({
  field: "standby",
  value: { metadata, standby: part },
})

describe("whatsappWebhookEcho", () => {
  test.each([
    ["Business-app echoes", body(smbEchoes)],
    ["a standby echo", body(standby({ message_echoes: [echoItem] }))],
  ])("treats %s as echo-only", (_label, raw) => {
    expect(whatsappWebhookEcho.markers.some((m) => raw.includes(m))).toBe(true)
    expect(whatsappWebhookEcho.isEchoOnly(JSON.parse(raw))).toBe(true)
  })

  test.each([
    [
      "an echo batched with a customer message",
      body(smbEchoes, {
        field: "messages",
        value: { metadata, messages: [{ id: "wamid.m" }] },
      }),
    ],
    [
      "a standby echo next to a standby customer message",
      body(
        standby({ message_echoes: [echoItem], messages: [{ id: "wamid.m" }] }),
      ),
    ],
    [
      "a standby echo next to standby statuses",
      body(
        standby({ message_echoes: [echoItem], statuses: [{ id: "wamid.s" }] }),
      ),
    ],
    [
      "a standby change with no echoes",
      body(standby({ messages: [{ id: "wamid.m" }] })),
    ],
    ["an entry with no changes", body()],
  ])("keeps %s", (_label, raw) => {
    expect(whatsappWebhookEcho.isEchoOnly(JSON.parse(raw))).toBe(false)
  })
})
