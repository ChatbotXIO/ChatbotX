// @vitest-environment node

import type { WorkspaceApiTokenPermission } from "@chatbotx.io/database/partials"
import type { AnyProcedure } from "@orpc/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  findWorkspaceByTokenHash,
  isWorkspaceScheduledForDeletion,
  getAccessState,
  isAtLimit,
  assertApiNotRateLimited,
  sendManualEvent,
  getManualEvent,
  findByContactWithInboxes,
  resolveContactInboxForConversation,
  resolveIdByIdentifier,
} = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
  sendManualEvent: vi.fn(),
  getManualEvent: vi.fn(),
  findByContactWithInboxes: vi.fn(),
  resolveContactInboxForConversation: vi.fn(),
  resolveIdByIdentifier: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  workspaceApiTokenService: { findWorkspaceByTokenHash },
  isWorkspaceScheduledForDeletion,
  userQuotaService: { getAccessState },
  quotaEnforcementService: { isAtLimit },
  conversationService: {
    findByContactWithInboxes,
    resolveContactInboxForConversation,
  },
  contactService: { resolveIdByIdentifier },
  sendManualEvent,
  getManualEvent,
  metaCapiSupportStates: [
    "supported",
    "unsupportedChannel",
    "unsupportedLogin",
  ],
  metaCapiFailureReasons: [
    "notConnected",
    "noClickId",
    "outcomeUnknown",
    "expired",
    "deliveryFailed",
  ],
}))

vi.mock("@chatbotx.io/redis", () => ({
  withCache: vi.fn((_key: string, loader: () => unknown) => loader()),
  invalidateCacheByTags: vi.fn(),
}))

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/rate-limit/api-rate-limit", () => ({
  assertApiNotRateLimited,
}))

vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: () => "203.0.113.9",
}))

vi.mock("@/env", () => ({ isCloud: () => true }))

// Same stub as ads-public-scope.test.ts: `authorizedAPI` would pull in the
// whole better-auth stack.
vi.mock("@/middlewares/auth", () => ({
  authMiddleware: vi.fn(),
}))

const { call } = await import("@orpc/server")
const { metaCapiEventsPublicRouter } = await import(
  "../src/features/meta-conversions/api/public"
)

const TOKEN = "cbx_ws_fixture"

const authResult = (
  scopes: string[] | null,
  permission: WorkspaceApiTokenPermission = "full",
) => ({
  workspace: { id: "ws-1", ownerId: "owner-1", targetCountry: "VN" },
  apiToken: { id: "token-1", permission, scopes },
})

const invoke = (procedure: AnyProcedure, input: Record<string, unknown>) =>
  call(procedure, input, {
    context: { headers: new Headers({ Authorization: `Bearer ${TOKEN}` }) },
  })

const createInput = {
  identifier: "id:5",
  eventName: "Purchase",
  value: "19.99",
}

beforeEach(() => {
  vi.clearAllMocks()
  isWorkspaceScheduledForDeletion.mockReturnValue(false)
  getAccessState.mockResolvedValue({ blocked: false })
  isAtLimit.mockResolvedValue(false)
  assertApiNotRateLimited.mockResolvedValue(undefined)
  resolveIdByIdentifier.mockResolvedValue("5")
  findByContactWithInboxes.mockResolvedValue({ id: "900", contactId: "5" })
  resolveContactInboxForConversation.mockResolvedValue({
    id: "31",
    inboxId: "3",
    contactId: "5",
    referral: null,
  })
})

describe("real router: meta CAPI events scope wiring", () => {
  test("a contacts-scoped token is denied create and get with FORBIDDEN", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["contacts"]))

    await expect(
      invoke(metaCapiEventsPublicRouter.create, createInput),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'ads' scope",
    })
    await expect(
      invoke(metaCapiEventsPublicRouter.get, { id: "77" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(sendManualEvent).not.toHaveBeenCalled()
  })

  test("a read-only token cannot send an event but can read its status", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"], "read_only"))
    getManualEvent.mockResolvedValue({
      event: {
        id: "77",
        eventName: "Purchase",
        status: "sent",
        failureReason: null,
        orderId: null,
        createdAt: new Date("2026-11-29T08:00:00.000Z"),
        sentAt: new Date("2026-11-29T08:00:05.000Z"),
      },
      contactId: "5",
    })

    await expect(
      invoke(metaCapiEventsPublicRouter.create, createInput),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Read-only token cannot perform this operation",
    })
    expect(sendManualEvent).not.toHaveBeenCalled()
    await expect(
      invoke(metaCapiEventsPublicRouter.get, { id: "77" }),
    ).resolves.toMatchObject({ id: "77", status: "sent" })
  })

  test("an ads-scoped token sends an event and gets the final outcome back", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    sendManualEvent.mockResolvedValue({
      id: "77",
      eventName: "Purchase",
      status: "sent",
      failureReason: null,
      orderId: null,
      duplicate: false,
      createdAt: new Date("2026-11-29T08:00:00.000Z"),
      sentAt: new Date("2026-11-29T08:00:01.000Z"),
    })

    await expect(
      invoke(metaCapiEventsPublicRouter.create, createInput),
    ).resolves.toMatchObject({ id: "77", status: "sent", duplicate: false })
    expect(sendManualEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace: expect.objectContaining({ id: "ws-1" }),
        conversationId: "900",
        createdById: undefined,
      }),
    )
  })

  test("an email (SMTP) inbox is refused with 422 and no conversation is opened", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    resolveContactInboxForConversation.mockResolvedValue({
      id: "32",
      inboxId: "4",
      contactId: "5",
      channel: "smtp",
      referral: null,
    })
    const { ChatbotXException } = await import("@chatbotx.io/business/errors")
    sendManualEvent.mockRejectedValue(
      new ChatbotXException("unsupported", "metaCapiChannelUnsupported", 422),
    )

    await expect(
      invoke(metaCapiEventsPublicRouter.create, {
        ...createInput,
        inboxId: "4",
      }),
    ).rejects.toMatchObject({
      code: "metaCapiChannelUnsupported",
      status: 422,
    })
    // `resolveContactInboxForSend` (which opens an email thread) is not even
    // part of the mocked service: reaching it would throw a TypeError instead.
    expect(findByContactWithInboxes).toHaveBeenCalledTimes(1)
  })

  test("a get of another workspace's or non-manual event is a 404", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    getManualEvent.mockResolvedValue(null)

    await expect(
      invoke(metaCapiEventsPublicRouter.get, { id: "77" }),
    ).rejects.toMatchObject({ status: 404 })
    expect(getManualEvent).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "77",
    })
  })
})
