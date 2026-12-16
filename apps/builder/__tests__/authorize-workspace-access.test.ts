import type { HTTPMethod } from "@orpc/server"
import { beforeEach, describe, expect, test, vi } from "vitest"
import { FILTER_VALUE_LABELS_POST_PATH } from "@/features/contact-filter/lib/api-paths"
import { CONVERSATIONS_LIST_POST_PATH } from "@/features/conversations/lib/api-paths"

const { getAccessState, isAtLimit, isBillingEnabled } = vi.hoisted(() => ({
  getAccessState: vi.fn(),
  isAtLimit: vi.fn(),
  isBillingEnabled: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  isBillingEnabled,
  quotaEnforcementService: { isAtLimit },
  userQuotaService: { getAccessState },
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class ChatbotXException extends Error {
    code: string
    httpStatusCode: number
    constructor(message: string, code = "systemError", httpStatusCode = 400) {
      super(message)
      this.name = "ChatbotXException"
      this.code = code
      this.httpStatusCode = httpStatusCode
    }
  },
}))

const {
  assertWorkspaceOwnerAccessForMethod,
  checkWorkspaceOwnerAccess,
  isReadOnlyTokenAllowedMethod,
  isWorkspaceMutationMethod,
  workspaceAccessDenialException,
  workspaceAccessDenialOrpcError,
} = await import("@/lib/workspace/authorize-workspace-access")
const { ADS_CAMPAIGNS_INSIGHTS_PATH } = await import(
  "@/features/ads-campaign/lib/api-paths"
)

beforeEach(() => {
  vi.clearAllMocks()
})

describe("checkWorkspaceOwnerAccess", () => {
  test("returns null without billing regardless of quota state", async () => {
    isBillingEnabled.mockResolvedValue(false)

    const result = await checkWorkspaceOwnerAccess({ ownerId: "owner-1" })

    expect(result).toBeNull()
    expect(getAccessState).not.toHaveBeenCalled()
  })

  test("returns 'trialExpired' when the owner's access state is blocked for a non-mac reason", async () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({
      blocked: true,
      reason: "status",
      planName: null,
      status: "expired",
      trialEndsAt: null,
    })

    const result = await checkWorkspaceOwnerAccess({ ownerId: "owner-1" })

    expect(result).toBe("trialExpired")
  })

  test("returns 'macLimitReached' when already blocked for the mac reason", async () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({
      blocked: true,
      reason: "mac",
      planName: null,
      status: "active",
      trialEndsAt: null,
    })

    const result = await checkWorkspaceOwnerAccess({ ownerId: "owner-1" })

    expect(result).toBe("macLimitReached")
    expect(isAtLimit).not.toHaveBeenCalled()
  })

  test("returns 'macLimitReached' when not blocked by status but the pool is at the mac limit", async () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({
      blocked: false,
      reason: null,
      planName: "pro",
      status: "active",
      trialEndsAt: null,
    })
    isAtLimit.mockResolvedValue(true)

    const result = await checkWorkspaceOwnerAccess({ ownerId: "owner-1" })

    expect(result).toBe("macLimitReached")
    expect(isAtLimit).toHaveBeenCalledWith({ userId: "owner-1", metric: "mac" })
  })

  test("returns null when not blocked and under the mac limit", async () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({
      blocked: false,
      reason: null,
      planName: "pro",
      status: "active",
      trialEndsAt: null,
    })
    isAtLimit.mockResolvedValue(false)

    const result = await checkWorkspaceOwnerAccess({ ownerId: "owner-1" })

    expect(result).toBeNull()
  })
})

describe("the Posts area's read-through-POST routes", () => {
  const dryRuns = [
    "/v1/posts/validate",
    "/v1/posts/preview",
    "/workspaces/{workspaceId}/social-posts/validate",
    "/workspaces/{workspaceId}/social-posts/preview",
    "/v1/posts/ai/review",
    "/workspaces/{workspaceId}/social-posts/ai/review",
  ]
  const commentReads = [
    "/v1/channel-posts/management/merge-view",
    "/workspaces/{workspaceId}/channel-posts/management/merge-view",
  ]

  test.each([
    ...dryRuns,
    ...commentReads,
  ])("%s stays open on a trial-expired workspace", async (path) => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method: "POST",
        ownerId: "owner-1",
        path,
      }),
    ).resolves.toBeUndefined()
  })

  test("the comment export consumes a message, so it is refused on a trial-expired workspace", async () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method: "POST",
        ownerId: "owner-1",
        path: "/v1/channel-posts/management/export",
      }),
    ).rejects.toThrow("Trial expired")
  })

  test("creating or changing a post is still refused on a trial-expired workspace", async () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })

    for (const [method, path] of [
      ["POST", "/v1/posts"],
      ["PATCH", "/v1/posts/{id}"],
      ["POST", "/v1/posts/{id}/duplicate"],
    ] as const) {
      await expect(
        assertWorkspaceOwnerAccessForMethod({
          method,
          ownerId: "owner-1",
          path,
        }),
      ).rejects.toThrow("Trial expired")
    }
  })

  test.each([
    "/v1/posts/validate",
    "/v1/posts/preview",
    "/v1/posts/ai/review",
    "/v1/channel-posts/management/merge-view",
  ])("a read_only token may call %s", (path) => {
    expect(isReadOnlyTokenAllowedMethod("POST", path)).toBe(true)
  })

  test("a read_only token may not export comments or create a post", () => {
    expect(
      isReadOnlyTokenAllowedMethod(
        "POST",
        "/v1/channel-posts/management/export",
      ),
    ).toBe(false)
    expect(isReadOnlyTokenAllowedMethod("POST", "/v1/posts")).toBe(false)
    expect(isReadOnlyTokenAllowedMethod("PATCH", "/v1/posts/{id}")).toBe(false)
    expect(
      isReadOnlyTokenAllowedMethod("POST", "/v1/posts/{id}/duplicate"),
    ).toBe(false)
  })
})

describe("repeating posts on a trial-expired workspace", () => {
  const blocked = () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })
  }

  test.each([
    ["POST", "/v1/posts/{id}/recurrence/pause"],
    ["POST", "/workspaces/{workspaceId}/social-posts/{id}/recurrence/pause"],
    ["DELETE", "/v1/posts/{id}/recurrence"],
    ["POST", "/v1/posts/{id}/unschedule"],
    ["POST", "/workspaces/{workspaceId}/social-posts/{id}/unschedule"],
  ] as const)("%s %s stays open: it only takes work away", async (method, path) => {
    blocked()

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method,
        ownerId: "owner-1",
        path,
      }),
    ).resolves.toBeUndefined()
  })

  test.each([
    ["PUT", "/v1/posts/{id}/recurrence"],
    ["POST", "/v1/posts/{id}/recurrence/resume"],
    ["POST", "/v1/posts/{id}/reschedule"],
    ["POST", "/v1/posts/{id}/recurrence/occurrences/skip"],
    ["POST", "/v1/posts/{id}/recurrence/occurrences/restore"],
  ] as const)("%s %s is refused", async (method, path) => {
    blocked()

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method,
        ownerId: "owner-1",
        path,
      }),
    ).rejects.toThrow("Trial expired")
  })

  test("a read_only token cannot pause or end a series", () => {
    expect(
      isReadOnlyTokenAllowedMethod("POST", "/v1/posts/{id}/recurrence/pause"),
    ).toBe(false)
    expect(
      isReadOnlyTokenAllowedMethod("DELETE", "/v1/posts/{id}/recurrence"),
    ).toBe(false)
  })
})

describe("post feeds on a trial-expired workspace", () => {
  const blocked = () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })
  }

  test.each([
    ["POST", "/v1/post-feeds/{id}/pause"],
    ["POST", "/workspaces/{workspaceId}/post-feeds/{id}/pause"],
    ["DELETE", "/v1/post-feeds/{id}"],
  ] as const)("%s %s stays open: it only takes work away", async (method, path) => {
    blocked()

    await expect(
      assertWorkspaceOwnerAccessForMethod({ method, ownerId: "owner-1", path }),
    ).resolves.toBeUndefined()
  })

  test.each([
    ["POST", "/v1/post-feeds"],
    ["PATCH", "/v1/post-feeds/{id}"],
    ["POST", "/v1/post-feeds/{id}/resume"],
    ["POST", "/v1/post-feeds/{id}/check"],
    ["POST", "/v1/post-feeds/preview"],
  ] as const)("%s %s is refused", async (method, path) => {
    blocked()

    await expect(
      assertWorkspaceOwnerAccessForMethod({ method, ownerId: "owner-1", path }),
    ).rejects.toThrow("Trial expired")
  })

  test("a read_only token cannot write feeds or run the fetching preview", () => {
    for (const [method, path] of [
      ["POST", "/v1/post-feeds/{id}/pause"],
      ["POST", "/v1/post-feeds/preview"],
      ["DELETE", "/v1/post-feeds/{id}"],
    ] as const) {
      expect(isReadOnlyTokenAllowedMethod(method, path)).toBe(false)
    }
    expect(isReadOnlyTokenAllowedMethod("GET", "/v1/post-feeds")).toBe(true)
  })
})

describe("assertWorkspaceOwnerAccessForMethod", () => {
  test("allows the conversation list POST but denies other POST routes", async () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({
      blocked: true,
      reason: "status",
      planName: null,
      status: "expired",
      trialEndsAt: null,
    })

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method: "POST",
        path: CONVERSATIONS_LIST_POST_PATH,
        ownerId: "owner-1",
      }),
    ).resolves.toBeUndefined()
    expect(getAccessState).not.toHaveBeenCalled()

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method: "POST",
        path: "/workspaces/{workspaceId}/conversations/assign",
        ownerId: "owner-1",
      }),
    ).rejects.toMatchObject({ code: "trialExpired" })
  })
})

describe("isWorkspaceMutationMethod", () => {
  test.each<[HTTPMethod | undefined, boolean]>([
    ["GET", false],
    ["HEAD", false],
    ["DELETE", false],
    ["POST", true],
    ["PUT", true],
    ["PATCH", true],
    [undefined, true],
  ])("method %s → mutation=%s", (method, expected) => {
    expect(isWorkspaceMutationMethod(method)).toBe(expected)
  })
})

describe("isReadOnlyTokenAllowedMethod", () => {
  test("allows GET/HEAD regardless of path", () => {
    expect(isReadOnlyTokenAllowedMethod("GET")).toBe(true)
    expect(isReadOnlyTokenAllowedMethod("HEAD")).toBe(true)
  })

  test("allows POST to the allowlisted ads campaigns insights path", () => {
    expect(
      isReadOnlyTokenAllowedMethod("POST", ADS_CAMPAIGNS_INSIGHTS_PATH),
    ).toBe(true)
  })

  test("allows POST to the template dependency and locked-resource previews", () => {
    expect(
      isReadOnlyTokenAllowedMethod(
        "POST",
        "/v1/templates/dependencies-preview",
      ),
    ).toBe(true)
    expect(
      isReadOnlyTokenAllowedMethod("POST", "/v1/templates/locked-resources"),
    ).toBe(true)
    expect(isReadOnlyTokenAllowedMethod("POST", "/v1/templates/save")).toBe(
      false,
    )
  })

  test("allows POST to the public filter value-labels read, and not its PUT", () => {
    expect(
      isReadOnlyTokenAllowedMethod("POST", "/v1/contacts/filter-value-labels"),
    ).toBe(true)
    expect(
      isReadOnlyTokenAllowedMethod("PUT", "/v1/contacts/filter-value-labels"),
    ).toBe(false)
  })

  test("allows POST to contacts.search for a read_only token, and still blocks a contact mutation", () => {
    expect(isReadOnlyTokenAllowedMethod("POST", "/v1/contacts/search")).toBe(
      true,
    )
    expect(isReadOnlyTokenAllowedMethod("POST", "/v1/contacts")).toBe(false)
    expect(isReadOnlyTokenAllowedMethod("PATCH", "/v1/contacts/{id}")).toBe(
      false,
    )
  })

  test("does not let a read_only token run the broadcast audience preview", () => {
    expect(
      isReadOnlyTokenAllowedMethod("POST", "/v1/broadcasts/audience/preview"),
    ).toBe(false)
  })

  test("rejects POST/PUT/PATCH to every other path", () => {
    expect(isReadOnlyTokenAllowedMethod("POST", "/v1/ads/campaigns")).toBe(
      false,
    )
    expect(
      isReadOnlyTokenAllowedMethod("PUT", ADS_CAMPAIGNS_INSIGHTS_PATH),
    ).toBe(false)
    expect(
      isReadOnlyTokenAllowedMethod("PATCH", ADS_CAMPAIGNS_INSIGHTS_PATH),
    ).toBe(false)
  })

  test("rejects POST with no path at all", () => {
    expect(isReadOnlyTokenAllowedMethod("POST")).toBe(false)
    expect(isReadOnlyTokenAllowedMethod("POST", undefined)).toBe(false)
  })

  test("rejects POST to the conversations list path — it is allow-listed for the trial gate only, not for read_only tokens", () => {
    expect(
      isReadOnlyTokenAllowedMethod("POST", CONVERSATIONS_LIST_POST_PATH),
    ).toBe(false)
  })
})

describe("assertWorkspaceOwnerAccessForMethod", () => {
  test("keeps contacts.search open on a trial-expired workspace, and creating a contact refused", async () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method: "POST",
        ownerId: "owner-1",
        path: "/v1/contacts/search",
      }),
    ).resolves.toBeUndefined()
    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method: "POST",
        ownerId: "owner-1",
        path: "/v1/contacts",
      }),
    ).rejects.toThrow("Trial expired")
  })

  test("allows the conversations list POST path for a trial-expired workspace", async () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method: "POST",
        ownerId: "owner-1",
        path: "/workspaces/{workspaceId}/conversations/list",
      }),
    ).resolves.toBeUndefined()
  })

  test("allows the filter value labels POST path for a trial-expired workspace", async () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method: "POST",
        ownerId: "owner-1",
        path: FILTER_VALUE_LABELS_POST_PATH,
      }),
    ).resolves.toBeUndefined()
  })

  test.each([
    "/v1/template-installations/{id}/uninstall",
    "/v1/template-installations/{id}/uninstall/cancel",
    "/v1/templates/{id}/installers/{installerId}/uninstall",
  ])("allows template uninstall %s on a trial-expired workspace (UI parity)", async (path) => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method: "POST",
        ownerId: "owner-1",
        path,
      }),
    ).resolves.toBeUndefined()
    // A write: never opened to read_only tokens.
    expect(isReadOnlyTokenAllowedMethod("POST", path)).toBe(false)
  })

  test("allows stopping a broadcast on a trial-expired workspace (UI parity)", async () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method: "POST",
        ownerId: "owner-1",
        path: "/v1/broadcasts/{id}/stop",
      }),
    ).resolves.toBeUndefined()
  })

  test("a read_only token still cannot stop a broadcast", () => {
    expect(
      isReadOnlyTokenAllowedMethod("POST", "/v1/broadcasts/{id}/stop"),
    ).toBe(false)
  })

  test.each([
    ["a contact scan", "/v1/contact-scans/cancel"],
    ["a contact sync", "/v1/contact-syncs/{runId}/cancel"],
    ["an AI media job", "/v1/posts/ai/media/{id}/cancel"],
    [
      "an AI media job (session)",
      "/workspaces/{workspaceId}/social-posts/ai/media/{id}/cancel",
    ],
  ])("allows cancelling %s on a trial-expired workspace (UI parity), never for a read_only token", async (_label, path) => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method: "POST",
        ownerId: "owner-1",
        path,
      }),
    ).resolves.toBeUndefined()
    expect(isReadOnlyTokenAllowedMethod("POST", path)).toBe(false)
  })

  test.each([
    [
      "create a plan",
      "POST",
      "/workspaces/{workspaceId}/social-posts/ai/plans",
    ],
    [
      "replace a plan line",
      "POST",
      "/workspaces/{workspaceId}/social-posts/ai/plans/{id}/items/{itemId}/replace",
    ],
    [
      "skip a plan line",
      "POST",
      "/workspaces/{workspaceId}/social-posts/ai/plans/{id}/items/{itemId}/skip",
    ],
    [
      "start the drafts of a plan",
      "POST",
      "/workspaces/{workspaceId}/social-posts/ai/plans/{id}/drafts",
    ],
    [
      "start the drafts of a plan (API)",
      "POST",
      "/v1/posts/ai/plans/{id}/drafts",
    ],
  ] as const)("refuses to %s on a trial-expired workspace", async (_label, method, path) => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method,
        ownerId: "owner-1",
        path,
      }),
    ).rejects.toMatchObject({ code: "trialExpired", status: 403 })
  })

  test.each([
    "/workspaces/{workspaceId}/social-posts/ai/plans",
    "/workspaces/{workspaceId}/social-posts/ai/plans/{id}",
  ])("reading plans (GET %s) stays open on a trial-expired workspace", async (path) => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method: "GET",
        ownerId: "owner-1",
        path,
      }),
    ).resolves.toBeUndefined()
  })

  test("blocks a different POST path for a trial-expired workspace", async () => {
    isBillingEnabled.mockResolvedValue(true)
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })

    await expect(
      assertWorkspaceOwnerAccessForMethod({
        method: "POST",
        ownerId: "owner-1",
        path: "/workspaces/{workspaceId}/conversations/archive",
      }),
    ).rejects.toMatchObject({ code: "trialExpired", status: 403 })
  })
})

describe("workspaceAccessDenialException", () => {
  test("carries the reason as the code and a 403 status", () => {
    const error = workspaceAccessDenialException("trialExpired")

    expect(error.code).toBe("trialExpired")
    expect(error.httpStatusCode).toBe(403)
  })
})

describe("workspaceAccessDenialOrpcError", () => {
  test("carries the reason as the ORPCError code and a 403 status", () => {
    const error = workspaceAccessDenialOrpcError("macLimitReached")

    expect(error.code).toBe("macLimitReached")
    expect(error.status).toBe(403)
  })
})
