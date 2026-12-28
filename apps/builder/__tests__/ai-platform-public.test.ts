// @vitest-environment node

import { call } from "@orpc/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

const {
  findWorkspaceByTokenHash,
  isWorkspaceScheduledForDeletion,
  getAccessState,
  isAtLimit,
  assertApiNotRateLimited,
  aiPlatformWorkspaceService,
} = vi.hoisted(() => ({
  findWorkspaceByTokenHash: vi.fn(),
  isWorkspaceScheduledForDeletion: vi.fn().mockReturnValue(false),
  getAccessState: vi.fn().mockResolvedValue({ blocked: false }),
  isAtLimit: vi.fn().mockResolvedValue(false),
  assertApiNotRateLimited: vi.fn().mockResolvedValue(undefined),
  aiPlatformWorkspaceService: { getStatus: vi.fn(), setEnabled: vi.fn() },
}))

vi.mock("@chatbotx.io/business", () => ({
  isBillingEnabled: async () => true,
  workspaceApiTokenService: { findWorkspaceByTokenHash },
  isWorkspaceScheduledForDeletion,
  userQuotaService: { getAccessState },
  quotaEnforcementService: { isAtLimit },
}))

vi.mock("@chatbotx.io/business/ai-platform", async () => {
  const { isAiPlatformError } = await import(
    "@chatbotx.io/business/ai-platform/client"
  )
  return { aiPlatformWorkspaceService, isAiPlatformError }
})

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
vi.mock("@/middlewares/auth", () => ({ authMiddleware: vi.fn() }))

const { aiPlatformPublicRouter } = await import(
  "../src/features/ai-platform/api/public"
)
const { isMobileMemberRoute } = await import(
  "@/lib/mobile-auth/member-route-allowlist"
)
const { AiPlatformError } = await import(
  "@chatbotx.io/business/ai-platform/client"
)

const TOKEN = "cbx_ws_fixture"

const authResult = (
  scopes: string[] | null,
  permission: "full" | "read_only" = "full",
) => ({
  workspace: { id: "ws-1", ownerId: "owner-1" },
  apiToken: { id: "token-1", permission, scopes },
})

const context = {
  context: { headers: new Headers({ Authorization: `Bearer ${TOKEN}` }) },
}

const STATUS = {
  enabled: true,
  autoReply: false,
  fallback: true,
  free: false,
  available: true,
  provider: "openai",
  models: [
    {
      model: "gpt-transcribe",
      capabilities: ["speechToText"],
      creditPrice: { type: "perMinute", perMinute: 5.85 },
    },
    {
      model: "gpt-mini",
      capabilities: ["chat"],
      creditPrice: { type: "token", inputPer1M: 195, outputPer1M: 780 },
    },
  ],
  defaultModels: { chat: "gpt-mini" },
}

beforeEach(() => {
  vi.clearAllMocks()
  isWorkspaceScheduledForDeletion.mockReturnValue(false)
  getAccessState.mockResolvedValue({ blocked: false })
  isAtLimit.mockResolvedValue(false)
  assertApiNotRateLimited.mockResolvedValue(undefined)
  aiPlatformWorkspaceService.getStatus.mockResolvedValue(STATUS)
  aiPlatformWorkspaceService.setEnabled.mockResolvedValue(STATUS)
})

describe("aiPlatform.get", () => {
  test("returns the status of the token's workspace", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["integrations"]))

    await expect(
      call(aiPlatformPublicRouter.get, {}, context),
    ).resolves.toEqual(STATUS)
    expect(aiPlatformWorkspaceService.getStatus).toHaveBeenCalledWith({
      workspaceId: "ws-1",
    })
  })

  test("a read-only token may read", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["integrations"], "read_only"),
    )
    await expect(
      call(aiPlatformPublicRouter.get, {}, context),
    ).resolves.toMatchObject({ enabled: true })
  })

  test("the output never carries a cost price or the markup", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["integrations"]))
    aiPlatformWorkspaceService.getStatus.mockResolvedValue({
      ...STATUS,
      markupBps: 3000,
      models: [
        {
          ...STATUS.models[0],
          pricing: {
            type: "token",
            inputMicroUsdPer1M: 150_000,
            outputMicroUsdPer1M: 600_000,
          },
        },
      ],
    })

    const json = JSON.stringify(
      await call(aiPlatformPublicRouter.get, {}, context),
    )
    for (const leaked of ["markupBps", "MicroUsd", "pricing"]) {
      expect(json).not.toContain(leaked)
    }
  })

  test("a token without the integrations scope is refused", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["channels"]))

    await expect(
      call(aiPlatformPublicRouter.get, {}, context),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Token is not authorized for the 'integrations' scope",
    })
    expect(aiPlatformWorkspaceService.getStatus).not.toHaveBeenCalled()
  })
})

describe("aiPlatform.update", () => {
  test("a full token turns it on through the shared service method", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["integrations"]))

    await expect(
      call(aiPlatformPublicRouter.update, { enabled: true }, context),
    ).resolves.toEqual(STATUS)
    expect(aiPlatformWorkspaceService.setEnabled).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      enabled: true,
    })
  })

  test("PATCH autoReply alone targets the token workspace and preserves the main switch", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["integrations"]))
    aiPlatformWorkspaceService.setEnabled.mockResolvedValueOnce({
      ...STATUS,
      autoReply: true,
    })
    await expect(
      call(aiPlatformPublicRouter.update, { autoReply: true }, context),
    ).resolves.toEqual({ ...STATUS, autoReply: true })
    expect(aiPlatformWorkspaceService.setEnabled).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      autoReply: true,
    })
  })

  test("PATCH fallback alone is accepted", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["integrations"]))
    await call(aiPlatformPublicRouter.update, { fallback: false }, context)
    expect(aiPlatformWorkspaceService.setEnabled).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      fallback: false,
    })
  })

  test.each([
    {},
    { enabled: false, autoReply: true },
  ])("rejects invalid switch combinations before writing %o", async (input) => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["integrations"]))
    await expect(
      call(aiPlatformPublicRouter.update, input, context),
    ).rejects.toMatchObject({ status: 422 })
    expect(aiPlatformWorkspaceService.setEnabled).not.toHaveBeenCalled()
  })

  test("an unrestricted token may update", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(null))
    await expect(
      call(aiPlatformPublicRouter.update, { enabled: false }, context),
    ).resolves.toEqual(STATUS)
  })

  test("a read-only token is refused before anything runs", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(
      authResult(["integrations"], "read_only"),
    )

    await expect(
      call(aiPlatformPublicRouter.update, { enabled: false }, context),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Read-only token cannot perform this operation",
    })
    expect(aiPlatformWorkspaceService.setEnabled).not.toHaveBeenCalled()
  })

  test("a token without the integrations scope is refused", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["flows"]))

    await expect(
      call(aiPlatformPublicRouter.update, { enabled: true }, context),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(aiPlatformWorkspaceService.setEnabled).not.toHaveBeenCalled()
  })

  test("turning on while not configured is a declared 422 aiPlatformNotConfigured", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["integrations"]))
    aiPlatformWorkspaceService.setEnabled.mockRejectedValue(
      new AiPlatformError("notConfigured"),
    )

    await expect(
      call(aiPlatformPublicRouter.update, { enabled: true }, context),
    ).rejects.toMatchObject({
      code: "aiPlatformNotConfigured",
      status: 422,
      defined: true,
    })
  })

  test("an expired plan cannot turn it on or off", async () => {
    findWorkspaceByTokenHash.mockResolvedValue(authResult(["integrations"]))
    getAccessState.mockResolvedValue({ blocked: true, reason: "status" })

    await expect(
      call(aiPlatformPublicRouter.update, { enabled: true }, context),
    ).rejects.toMatchObject({ status: 403 })
    expect(aiPlatformWorkspaceService.setEnabled).not.toHaveBeenCalled()
  })
})

describe("mobile member sessions", () => {
  test.each([
    ["GET", "/v1/ai-platform"],
    ["PATCH", "/v1/ai-platform"],
  ] as const)("%s %s is not a mobile member route", (method, path) => {
    expect(isMobileMemberRoute(method, path)).toBe(false)
  })
})
