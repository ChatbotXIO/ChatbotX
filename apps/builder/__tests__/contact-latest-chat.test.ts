import { describe, expect, test } from "vitest"
import { latestChatOf } from "@/features/contacts/lib/latest-chat"

describe("latestChatOf", () => {
  test("is the channel and Page of the inbox with the newest message", () => {
    expect(
      latestChatOf([
        {
          channel: "instagram",
          lastMessageAt: new Date("2026-12-01T00:00:00Z"),
          inbox: { name: "Old shop" },
        },
        {
          channel: "messenger",
          lastMessageAt: new Date("2026-12-04T00:00:00Z"),
          inbox: { name: "Shop A" },
        },
      ]),
    ).toEqual({ channel: "messenger", inboxName: "Shop A" })
  })

  test("an inbox that never had a message comes after one that did", () => {
    expect(
      latestChatOf([
        { channel: "instagram", lastMessageAt: null, inbox: { name: "Quiet" } },
        {
          channel: "messenger",
          lastMessageAt: "2026-12-04T00:00:00Z",
          inbox: { name: "Shop A" },
        },
      ]),
    ).toEqual({ channel: "messenger", inboxName: "Shop A" })
  })

  test("a contact without any inbox has no latest chat", () => {
    expect(latestChatOf([])).toBeNull()
  })
})
