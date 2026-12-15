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
  previewManualEvent,
  getManualEvent,
  findByContactWithInboxes,
  resolveContactInboxForConversation,
  resolveIdByIdentifier,
  sendManualTestEvent,
} = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
  sendManualEvent: vi.fn(),
  previewManualEvent: vi.fn(),
  sendManualTestEvent: vi.fn(),
  getManualEvent: vi.fn(),
  findByContactWithInboxes: vi.fn(),
  resolveContactInboxForConversation: vi.fn(),
  resolveIdByIdentifier: vi.fn(),
}))

vi.mock("@chatbotx.io/business", async () => ({
  isBillingEnabled: async () => true,
  MetaConversionsRequestError: (
    await import("../../../packages/business/src/meta-conversions/errors")
  ).MetaConversionsRequestError,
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
  previewManualEvent,
  sendManualTestEvent,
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
  bloomFilter: {},
  withCache: vi.fn((_key: string, loader: () => unknown) => loader()),
  invalidateCacheByTags: vi.fn(),
}))

vi.mock("@/lib/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}))

const idempotency = vi.hoisted(() => ({
  claimIdempotencyKey: vi.fn(),
  releaseIdempotencyKey: vi.fn(),
}))
vi.mock("@/lib/idempotency/api-idempotency", () => ({
  claimIdempotencyKey: idempotency.claimIdempotencyKey,
  releaseIdempotencyKey: idempotency.releaseIdempotencyKey,
  completeIdempotencyKey: vi.fn(),
  fingerprintInput: () => Promise.resolve("fingerprint"),
  isValidIdempotencyKey: () => true,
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

describe("real router: friendly fields of the contact send", () => {
  const sentResult = {
    id: "77",
    eventName: "LeadSubmitted",
    status: "sent",
    failureReason: null,
    orderId: null,
    duplicate: false,
    createdAt: new Date("2026-11-29T08:00:00.000Z"),
    sentAt: new Date("2026-11-29T08:00:01.000Z"),
  }

  test("`event` is an alias of `eventName`: the business layer gets it as given and the legacy output stays", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    sendManualEvent.mockResolvedValue(sentResult)

    const result = await invoke(metaCapiEventsPublicRouter.create, {
      identifier: "id:5",
      event: "lead",
      email: "a@b.co",
    })

    expect(result).toMatchObject({
      dryRun: false,
      eventName: "LeadSubmitted",
      id: "77",
    })
    expect(sendManualEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: "lead", eventName: undefined }),
    )
  })

  test.each([
    ["neither", { identifier: "id:5", value: "1" }],
    ["both", { identifier: "id:5", eventName: "Purchase", event: "purchase" }],
  ])("sending %s of eventName and event is refused before anything is sent", async (_label, body) => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))

    await expect(
      invoke(metaCapiEventsPublicRouter.create, body),
    ).rejects.toMatchObject({ status: 422 })
    expect(sendManualEvent).not.toHaveBeenCalled()
  })

  test("`custom` is not an event of this route", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))

    await expect(
      invoke(metaCapiEventsPublicRouter.create, {
        identifier: "id:5",
        event: "custom",
        customName: "x",
      }),
    ).rejects.toMatchObject({ status: 422 })
  })

  test("`orderNumber` is passed on for the business layer to resolve", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    sendManualEvent.mockResolvedValue({ ...sentResult, eventName: "Purchase" })

    await invoke(metaCapiEventsPublicRouter.create, {
      identifier: "id:5",
      eventName: "Purchase",
      orderNumber: 1001,
    })

    expect(sendManualEvent).toHaveBeenCalledWith(
      expect.objectContaining({ orderNumber: 1001 }),
    )
  })

  test("`dryRun` reports readiness and neither sends nor reserves the idempotency key", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    previewManualEvent.mockResolvedValue({
      ready: false,
      issues: [{ code: "destinationNotConnected", message: "not connected" }],
    })

    const result = await invoke(metaCapiEventsPublicRouter.create, {
      ...createInput,
      idempotencyKey: "k-1",
      dryRun: true,
    })

    expect(result).toEqual({
      dryRun: true,
      ready: false,
      issues: [{ code: "destinationNotConnected", message: "not connected" }],
    })
    expect(sendManualEvent).not.toHaveBeenCalled()
  })

  test("a dry run with an Idempotency-Key header is refused, so the key is never reserved by a check", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    idempotency.claimIdempotencyKey.mockResolvedValue({
      kind: "claimed",
      claimId: "claim-1",
    })

    await expect(
      call(
        metaCapiEventsPublicRouter.create,
        { ...createInput, dryRun: true } as never,
        {
          context: {
            headers: new Headers({
              Authorization: `Bearer ${TOKEN}`,
              "Idempotency-Key": "k-1",
            }),
          },
        },
      ),
    ).rejects.toMatchObject({ code: "dryRunNotIdempotent", status: 422 })
    expect(previewManualEvent).not.toHaveBeenCalled()
    // A refused call does not use up the limit.
    expect(assertApiNotRateLimited).not.toHaveBeenCalledWith(
      expect.objectContaining({ scope: "conversion-events-send-rate-limit" }),
    )
    // The middleware's claim is released with the error, so a real send with
    // the same key is not blocked or answered by this check.
    expect(idempotency.releaseIdempotencyKey).toHaveBeenCalledWith(
      expect.objectContaining({ claimId: "claim-1" }),
    )
  })

  test("a test send with an Idempotency-Key header is refused, so a later real send with the key is not blocked", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    idempotency.claimIdempotencyKey.mockResolvedValue({
      kind: "claimed",
      claimId: "claim-2",
    })

    await expect(
      call(
        metaCapiEventsPublicRouter.create,
        { ...createInput, testEventCode: "TEST12345" } as never,
        {
          context: {
            headers: new Headers({
              Authorization: `Bearer ${TOKEN}`,
              "Idempotency-Key": "k-1",
            }),
          },
        },
      ),
    ).rejects.toMatchObject({ code: "testNotIdempotent", status: 422 })
    expect(sendManualTestEvent).not.toHaveBeenCalled()
    expect(idempotency.releaseIdempotencyKey).toHaveBeenCalledWith(
      expect.objectContaining({ claimId: "claim-2" }),
    )
  })

  test("a dry run and a test send count toward the conversion send limit; a real send does not", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    previewManualEvent.mockResolvedValue({ ready: true, issues: [] })
    sendManualEvent.mockResolvedValue({ ...sentResult, eventName: "Purchase" })
    const limited = () =>
      assertApiNotRateLimited.mock.calls.filter(
        ([options]) => options?.scope === "conversion-events-send-rate-limit",
      )

    await invoke(metaCapiEventsPublicRouter.create, createInput)
    expect(limited()).toHaveLength(0)

    await invoke(metaCapiEventsPublicRouter.create, {
      ...createInput,
      dryRun: true,
    })
    await invoke(metaCapiEventsPublicRouter.create, {
      ...createInput,
      testEventCode: "TEST12345",
    })
    expect(limited()).toHaveLength(2)
    expect(limited()[0]?.[0]).toMatchObject({ key: "ws-1", limit: 5 })
  })

  test("a read-only token cannot even dry-run: the route is a write", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"], "read_only"))

    await expect(
      invoke(metaCapiEventsPublicRouter.create, {
        ...createInput,
        dryRun: true,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(previewManualEvent).not.toHaveBeenCalled()
  })

  test("a legacy request (eventName, no new field) is sent exactly as before", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["ads"]))
    sendManualEvent.mockResolvedValue({ ...sentResult, eventName: "Purchase" })

    await invoke(metaCapiEventsPublicRouter.create, createInput)

    expect(previewManualEvent).not.toHaveBeenCalled()
    expect(sendManualEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventName: "Purchase",
        value: "19.99",
        event: undefined,
        orderNumber: undefined,
      }),
    )
  })
})
