// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  assertWorkspaceSuperAdmin: vi.fn(),
  consumeOAuthNonce: vi.fn(),
  findForAuth: vi.fn(),
  checkWorkspaceOwnerAccess: vi.fn(),
  requirePage: vi.fn(),
  connect: vi.fn(),
  fetchCommentHelperPageToken: vi.fn(),
}))

vi.mock("@/lib/auth/assert-workspace-super-admin", () => ({
  assertWorkspaceSuperAdmin: mocks.assertWorkspaceSuperAdmin,
}))
vi.mock("@/lib/oauth-state-nonce", () => ({
  consumeOAuthNonce: mocks.consumeOAuthNonce,
}))
vi.mock("@/lib/workspace/authorize-workspace-access", () => ({
  checkWorkspaceOwnerAccess: mocks.checkWorkspaceOwnerAccess,
}))
vi.mock("@chatbotx.io/business", () => ({
  isWorkspaceScheduledForDeletion: (workspace: {
    scheduledDeletionAt?: Date | null
  }) => workspace.scheduledDeletionAt != null,
  workspaceService: { findForAuth: mocks.findForAuth },
  facebookPageHelperAccountService: {
    requirePage: mocks.requirePage,
    connect: mocks.connect,
  },
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  withAuditContext: (_context: unknown, run: () => unknown) => run(),
}))
vi.mock("@chatbotx.io/integration-messenger", () => ({
  CommentHelperConnectError: class extends Error {},
  fetchCommentHelperPageToken: mocks.fetchCommentHelperPageToken,
}))
vi.mock("@/lib/log", () => ({
  logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { completeCommentHelperConnect } = await import(
  "@/app/integrations/[...integration]/callback-comment-helper"
)

const input = {
  state: { helperChannelId: "11", nonce: "n" },
  workspaceId: "1",
  userId: "u",
  credentialConfig: { clientId: "c", clientSecret: "s" },
  callbackUrl: "https://app.test/integrations/messenger/callback",
  code: "code",
  request: { ipAddress: "1.1.1.1", userAgent: undefined },
}

describe("completeCommentHelperConnect write gates", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.consumeOAuthNonce.mockResolvedValue(true)
    mocks.assertWorkspaceSuperAdmin.mockResolvedValue(undefined)
    mocks.findForAuth.mockResolvedValue({
      ownerId: "o",
      scheduledDeletionAt: null,
    })
    mocks.checkWorkspaceOwnerAccess.mockResolvedValue(null)
    mocks.requirePage.mockResolvedValue({ pageId: "p1", inboxId: "i1" })
    mocks.fetchCommentHelperPageToken.mockResolvedValue({
      facebookUserId: "fb1",
      facebookUserName: "Helper",
      pageAccessToken: "page-token",
    })
    mocks.connect.mockResolvedValue({})
  })

  test("a writable workspace stores the helper", async () => {
    await expect(completeCommentHelperConnect(input)).resolves.toBe("connected")
    expect(mocks.connect).toHaveBeenCalledTimes(1)
  })

  test("a trial-expired workspace stores nothing and never calls Facebook", async () => {
    mocks.checkWorkspaceOwnerAccess.mockResolvedValue("trialExpired")
    await expect(completeCommentHelperConnect(input)).resolves.toBe(
      "workspaceLocked",
    )
    expect(mocks.fetchCommentHelperPageToken).not.toHaveBeenCalled()
    expect(mocks.connect).not.toHaveBeenCalled()
  })

  test("a workspace scheduled for deletion after the login started stores nothing", async () => {
    mocks.findForAuth.mockResolvedValue({
      ownerId: "o",
      scheduledDeletionAt: new Date(),
    })
    await expect(completeCommentHelperConnect(input)).resolves.toBe(
      "workspaceLocked",
    )
    expect(mocks.connect).not.toHaveBeenCalled()
  })

  test("a missing nonce stops before any check", async () => {
    mocks.consumeOAuthNonce.mockResolvedValue(false)
    await expect(completeCommentHelperConnect(input)).resolves.toBe(
      "sessionExpired",
    )
    expect(mocks.findForAuth).not.toHaveBeenCalled()
  })
})
