// @vitest-environment node

import { describe, expect, test } from "vitest"
import { bulkCapiConnectRequest } from "@/features/conversions/schema/destination"
import { BULK_CONNECT_MAX_INTEGRATIONS } from "@/features/meta-conversions/lib/capi-connect-result"

const selection = (channel: string, integrationId: string) => ({
  channel,
  integrationId,
})

describe("bulkCapiConnectRequest", () => {
  test("accepts Messenger Pages and Instagram accounts, leaving the mixed-channel refusal to the server", () => {
    expect(
      bulkCapiConnectRequest.safeParse({
        selections: [selection("messenger", "1"), selection("instagram", "2")],
      }).success,
    ).toBe(true)
  })

  test("WhatsApp is not bulk-connectable: its popup connects one number at a time", () => {
    expect(
      bulkCapiConnectRequest.safeParse({
        selections: [selection("whatsapp", "1")],
      }).success,
    ).toBe(false)
  })

  test("refuses an empty batch and more than one confirmation may connect", () => {
    const many = Array.from(
      { length: BULK_CONNECT_MAX_INTEGRATIONS + 1 },
      (_, index) => selection("messenger", String(index + 1)),
    )

    expect(bulkCapiConnectRequest.safeParse({ selections: [] }).success).toBe(
      false,
    )
    expect(bulkCapiConnectRequest.safeParse({ selections: many }).success).toBe(
      false,
    )
  })

  test("refuses an id that is not a numeric id", () => {
    expect(
      bulkCapiConnectRequest.safeParse({
        selections: [selection("messenger", "../etc")],
      }).success,
    ).toBe(false)
  })
})
