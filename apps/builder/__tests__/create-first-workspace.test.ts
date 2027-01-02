import { beforeEach, describe, expect, test, vi } from "vitest"
import enMessages from "../messages/en.json"

const mocks = vi.hoisted(() => ({
  mockEnsureConnectTargetForOwner: vi.fn(),
  mockEnsureFirstForOwner: vi.fn(),
  mockFindUserById: vi.fn(),
  mockResolveRequestTenantId: vi.fn(async () => "tenant-host"),
  mockRedirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`)
  }),
}))

vi.mock("@chatbotx.io/business", () => ({
  templateInstallIntentService: { clear: vi.fn(async () => undefined) },
  userService: { findById: mocks.mockFindUserById },
  workspaceService: {
    ensureConnectTargetForOwner: mocks.mockEnsureConnectTargetForOwner,
    ensureFirstForOwner: mocks.mockEnsureFirstForOwner,
  },
}))
vi.mock("../src/lib/tenant/request-tenant", () => ({
  resolveRequestTenantId: mocks.mockResolveRequestTenantId,
}))
vi.mock("next/navigation", () => ({ redirect: mocks.mockRedirect }))

const { ChatbotXException, workspaceLimitReachedException } = await import(
  "@chatbotx.io/business/errors"
)
const {
  CREATE_CHANNEL_ERROR_MESSAGE_KEYS,
  createFirstWorkspace,
  ensureConnectWorkspace,
  ensureFirstWorkspace,
  isCreateChannelErrorCode,
} = await import("../src/lib/workspace/create-first-workspace")

function hasKey(key: string): boolean {
  let node: unknown = enMessages
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null || !(part in node)) {
      return false
    }
    node = (node as Record<string, unknown>)[part]
  }
  return typeof node === "string"
}

describe("create-first-workspace", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.mockFindUserById.mockResolvedValue({
      id: "user-1",
      deletionRequestedAt: null,
    })
  })

  test("every error code maps to a message key that exists in en.json", () => {
    for (const key of Object.values(CREATE_CHANNEL_ERROR_MESSAGE_KEYS)) {
      expect(hasKey(key), key).toBe(true)
    }
  })

  test("recognises only the listed codes, never prototype members", () => {
    expect(isCreateChannelErrorCode("workspaceLimitReached")).toBe(true)
    expect(isCreateChannelErrorCode("sessionExpired")).toBe(true)
    expect(isCreateChannelErrorCode("toString")).toBe(false)
    expect(isCreateChannelErrorCode(undefined)).toBe(false)
  })

  test("createFirstWorkspace delegates to the empty-target service", async () => {
    mocks.mockEnsureConnectTargetForOwner.mockResolvedValue({ id: "ws-new" })

    await expect(createFirstWorkspace("user-1")).resolves.toEqual({
      id: "ws-new",
    })
    expect(mocks.mockEnsureConnectTargetForOwner).toHaveBeenCalledWith({
      ownerId: "user-1",
      name: "New Workspace",
      tx: undefined,
      quotaConsumption: undefined,
      hostTenantId: "tenant-host",
    })
    expect(mocks.mockEnsureFirstForOwner).not.toHaveBeenCalled()
  })

  test("ensureFirstWorkspace keeps using the first-workspace service", async () => {
    mocks.mockEnsureFirstForOwner.mockResolvedValue({ id: "ws-1" })

    await ensureFirstWorkspace("user-1", { name: "Ann's workspace" })
    expect(mocks.mockEnsureFirstForOwner).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Ann's workspace" }),
    )
    expect(mocks.mockEnsureConnectTargetForOwner).not.toHaveBeenCalled()
  })

  test("ensureFirstWorkspace passes the server-resolved host tenant down", async () => {
    mocks.mockEnsureFirstForOwner.mockResolvedValue({ id: "ws-1" })

    await ensureFirstWorkspace("user-1")
    expect(mocks.mockEnsureFirstForOwner).toHaveBeenCalledWith(
      expect.objectContaining({ hostTenantId: "tenant-host" }),
    )
  })

  test("ensureFirstWorkspace returns null on a plan-limit failure instead of redirecting", async () => {
    mocks.mockEnsureFirstForOwner.mockRejectedValue(
      workspaceLimitReachedException(),
    )

    await expect(ensureFirstWorkspace("user-1")).resolves.toBeNull()
    expect(mocks.mockRedirect).not.toHaveBeenCalled()
  })

  test("ensureFirstWorkspace rethrows unknown failures", async () => {
    mocks.mockEnsureFirstForOwner.mockRejectedValue(new Error("db down"))

    await expect(ensureFirstWorkspace("user-1")).rejects.toThrow("db down")
  })

  test.each([
    ["createFirstWorkspace", createFirstWorkspace],
    ["ensureFirstWorkspace", ensureFirstWorkspace],
    ["ensureConnectWorkspace", ensureConnectWorkspace],
  ])("%s creates nothing for an account pending deletion and redirects to the requested page", async (_name, create) => {
    mocks.mockFindUserById.mockResolvedValue({
      id: "user-1",
      deletionRequestedAt: new Date(),
    })

    await expect(create("user-1")).rejects.toThrow(
      "redirect:/account/delete?requested=1",
    )
    expect(mocks.mockFindUserById).toHaveBeenCalledWith("user-1")
    expect(mocks.mockEnsureConnectTargetForOwner).not.toHaveBeenCalled()
    expect(mocks.mockEnsureFirstForOwner).not.toHaveBeenCalled()
  })

  test("redirects to /channels/create?error=… on a plan-limit failure", async () => {
    mocks.mockEnsureConnectTargetForOwner.mockRejectedValue(
      workspaceLimitReachedException(),
    )

    await expect(createFirstWorkspace("user-1")).rejects.toThrow(
      "redirect:/channels/create?error=workspaceLimitReached",
    )
  })

  test("rethrows any other failure untouched, including unlisted ChatbotXException codes", async () => {
    mocks.mockEnsureConnectTargetForOwner.mockRejectedValueOnce(
      new Error("db down"),
    )
    await expect(createFirstWorkspace("user-1")).rejects.toThrow("db down")

    mocks.mockEnsureConnectTargetForOwner.mockRejectedValueOnce(
      new ChatbotXException("boom", "systemError"),
    )
    await expect(createFirstWorkspace("user-1")).rejects.toThrow("boom")

    expect(mocks.mockRedirect).not.toHaveBeenCalled()
  })
})
