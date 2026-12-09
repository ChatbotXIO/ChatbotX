import { describe, expect, test } from "vitest"
import { canSyncConversationMessages } from "@/features/conversations/utils/contact-inbox"

const contactInbox = (channel: string, status?: string | null) => ({
  channel,
  inbox: { status },
})

describe("canSyncConversationMessages", () => {
  test("a connected Messenger or Instagram inbox can sync", () => {
    expect(
      canSyncConversationMessages({
        contactInboxes: [contactInbox("messenger", "connected")],
      }),
    ).toBe(true)
    expect(
      canSyncConversationMessages({
        contactInboxes: [contactInbox("instagram")],
      }),
    ).toBe(true)
  })

  test("a disconnected inbox cannot, unless another one is connected", () => {
    expect(
      canSyncConversationMessages({
        contactInboxes: [contactInbox("messenger", "disconnected")],
      }),
    ).toBe(false)
    expect(
      canSyncConversationMessages({
        contactInboxes: [
          contactInbox("messenger", "disconnected"),
          contactInbox("instagram", "connected"),
        ],
      }),
    ).toBe(true)
  })

  test("other channels cannot sync", () => {
    expect(
      canSyncConversationMessages({
        contactInboxes: [contactInbox("whatsapp", "connected")],
      }),
    ).toBe(false)
  })
})
