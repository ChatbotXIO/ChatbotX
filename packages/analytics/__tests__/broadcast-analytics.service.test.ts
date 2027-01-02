import {
  clickedPayloadSchema,
  type MessageFailedPayload,
  type MessageSeenPayload,
} from "@chatbotx.io/flow-config"
import { beforeEach, describe, expect, test, vi } from "vitest"

const getUnreadBroadcastsWithWorkspace = vi.fn()
const getUnreadBroadcastsForContactInboxes = vi.fn()
const updateOccurredAtBulk = vi.fn()
const updateFailedBulk = vi.fn()
const updateClickedBulk = vi.fn()

vi.mock("@chatbotx.io/database/partials", () => ({
  channelTypes: { enum: { whatsapp: "whatsapp" } },
}))

vi.mock("../src/repositories/postgres", () => ({
  broadcastStatsRepository: {
    getBatchStats: vi.fn(),
    getContactIdsPage: vi.fn(),
    getContacts: vi.fn(),
    getStats: vi.fn(),
    getUnreadBroadcastsForContactInboxes,
    getUnreadBroadcastsWithWorkspace,
    updateClickedBulk,
    updateFailedBulk,
    updateOccurredAtBulk,
  },
}))

const seenPayload = {
  context: {
    workspaceId: "workspace-1",
    contactInboxId: "contact-inbox-1",
  },
  metadata: {},
  occurredAt: new Date("2026-07-21T00:00:00.000Z"),
} as unknown as MessageSeenPayload

const { broadcastAnalyticsService } = await import(
  "../src/services/broadcast-analytics.service"
)

beforeEach(() => {
  getUnreadBroadcastsWithWorkspace.mockReset()
  getUnreadBroadcastsForContactInboxes.mockReset()
  updateOccurredAtBulk.mockReset().mockResolvedValue(undefined)
  updateFailedBulk.mockReset().mockResolvedValue(undefined)
  updateClickedBulk.mockReset().mockResolvedValue(undefined)
})

const failedPayload = (willRetry?: boolean) =>
  ({
    context: { workspaceId: "workspace-1", contactId: "contact-1" },
    metadata: {
      type: "broadcast",
      broadcastId: "broadcast-1",
      contactInboxId: "contact-inbox-1",
    },
    errorData: { message: "provider error" },
    occurredAt: new Date("2026-07-21T00:00:00.000Z"),
    willRetry,
  }) as unknown as MessageFailedPayload

describe("BroadcastAnalyticsService.onFailed", () => {
  test("does not fail a recipient on an attempt that will be retried", async () => {
    await broadcastAnalyticsService.onFailed([failedPayload(true)])

    expect(updateFailedBulk).not.toHaveBeenCalled()
  })

  test.each([
    ["the final attempt", false],
    ["an emitter without retries", undefined],
  ])("fails the recipient on %s", async (_label, willRetry) => {
    await broadcastAnalyticsService.onFailed([failedPayload(willRetry)])

    expect(updateFailedBulk).toHaveBeenCalledWith([
      expect.objectContaining({
        broadcastId: "broadcast-1",
        contactId: "contact-1",
        contactInboxId: "contact-inbox-1",
      }),
    ])
  })
})

describe("BroadcastAnalyticsService", () => {
  test("sets seenAt only when a broadcast contact is seen (no deliveredAt write)", async () => {
    getUnreadBroadcastsWithWorkspace.mockResolvedValueOnce([
      {
        broadcastId: "broadcast-1",
        contactId: "contact-1",
        contactInboxId: "contact-inbox-1",
        broadcast: { id: "broadcast-1", workspaceId: "workspace-1" },
      },
    ])
    getUnreadBroadcastsForContactInboxes.mockResolvedValueOnce([
      {
        broadcastId: "broadcast-1",
        contactInboxId: "contact-inbox-1",
      },
    ])

    await broadcastAnalyticsService.onSeen([seenPayload])

    expect(updateOccurredAtBulk).toHaveBeenCalledTimes(1)
    const [items, updateField] = updateOccurredAtBulk.mock.calls[0]
    // A read receipt only updates seenAt; deliveredAt is owned by the send/delivery path.
    expect(updateField).toBe("seenAt")
    expect(items).toEqual([
      expect.objectContaining({
        broadcastId: "broadcast-1",
        contactInboxId: "contact-inbox-1",
      }),
    ])
  })

  test("credits the broadcast for a click that names it but no flow", async () => {
    const click = clickedPayloadSchema.parse({
      context: {
        workspaceId: "workspace-1",
        contactId: "contact-1",
        conversationId: "conversation-1",
        channel: "messenger",
        contactInboxId: "contact-inbox-1",
      },
      action: { broadcastId: "broadcast-1", clickType: "button" },
      occurredAt: new Date("2026-12-30T10:00:00.000Z"),
    })

    await broadcastAnalyticsService.onClicked([click])

    expect(updateClickedBulk).toHaveBeenCalledWith([
      {
        broadcastId: "broadcast-1",
        contactInboxId: "contact-inbox-1",
        occurredAt: new Date("2026-12-30T10:00:00.000Z"),
      },
    ])
  })
})
