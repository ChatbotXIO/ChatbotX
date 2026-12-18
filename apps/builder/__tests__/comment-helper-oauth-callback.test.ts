// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  assertWorkspaceSuperAdmin: vi.fn(),
  consumeOAuthNonce: vi.fn(),
  findForAuth: vi.fn(),
  checkWorkspaceOwnerAccess: vi.fn(),
  requirePage: vi.fn(),
  connect: vi.fn(),
  findUsableInviteById: vi.fn(),
  connectViaInvite: vi.fn(),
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
    findUsableInviteById: mocks.findUsableInviteById,
    connectViaInvite: mocks.connectViaInvite,
  },
}))
vi.mock("@chatbotx.io/business/audit", () => ({
  SYSTEM_ACTOR: "system",
  withAuditContext: (_context: unknown, run: () => unknown) => run(),
}))
vi.mock("@chatbotx.io/integration-messenger", () => ({
  CommentHelperConnectError: class extends Error {},
  fetchCommentHelperPageToken: mocks.fetchCommentHelperPageToken,
}))
vi.mock("@/lib/log", () => ({
  logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { completeCommentHelperConnect, completeCommentHelperInvite } =
  await import("@/app/integrations/[...integration]/callback-comment-helper")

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

const inviteInput = {
  state: { helperInviteId: "77", nonce: "n" },
  actorUserId: undefined,
  credentialConfig: vi.fn(() =>
    Promise.resolve({
      config: { clientId: "c", clientSecret: "s" },
      callbackUrl: "https://app.test/integrations/messenger/callback",
    }),
  ),
  code: "code",
  request: { ipAddress: "1.1.1.1", userAgent: undefined },
}

describe("completeCommentHelperInvite (no ChatbotX session)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.consumeOAuthNonce.mockResolvedValue(true)
    mocks.findForAuth.mockResolvedValue({
      ownerId: "o",
      scheduledDeletionAt: null,
    })
    mocks.checkWorkspaceOwnerAccess.mockResolvedValue(null)
    mocks.findUsableInviteById.mockResolvedValue({
      invite: { id: "77", workspaceId: "1", inboxId: "i1" },
      page: { pageId: "p1", inboxId: "i1" },
    })
    mocks.fetchCommentHelperPageToken.mockResolvedValue({
      facebookUserId: "fb1",
      facebookUserName: "Helper",
      pageAccessToken: "page-token",
    })
    mocks.connectViaInvite.mockResolvedValue({})
  })

  test("a usable invite stores the helper against the invite's own page", async () => {
    await expect(completeCommentHelperInvite(inviteInput)).resolves.toBe(
      "connected",
    )
    expect(mocks.fetchCommentHelperPageToken).toHaveBeenCalledWith(
      expect.objectContaining({ pageId: "p1" }),
    )
    expect(mocks.connectViaInvite).toHaveBeenCalledWith(
      expect.objectContaining({ inviteId: "77", facebookUserId: "fb1" }),
    )
    // No session check: being signed in to ChatbotX is not required.
    expect(mocks.assertWorkspaceSuperAdmin).not.toHaveBeenCalled()
  })

  test("a used, revoked or expired invite never calls Facebook", async () => {
    mocks.findUsableInviteById.mockResolvedValue(null)
    await expect(completeCommentHelperInvite(inviteInput)).resolves.toBe(
      "helperInviteUnusable",
    )
    expect(mocks.fetchCommentHelperPageToken).not.toHaveBeenCalled()
  })

  test("a missing nonce cookie stops before the invite is read", async () => {
    mocks.consumeOAuthNonce.mockResolvedValue(false)
    await expect(completeCommentHelperInvite(inviteInput)).resolves.toBe(
      "sessionExpired",
    )
    expect(mocks.findUsableInviteById).not.toHaveBeenCalled()
  })

  test("a read-only workspace stores nothing", async () => {
    mocks.checkWorkspaceOwnerAccess.mockResolvedValue("trialExpired")
    await expect(completeCommentHelperInvite(inviteInput)).resolves.toBe(
      "workspaceLocked",
    )
    expect(mocks.connectViaInvite).not.toHaveBeenCalled()
  })

  test("the page admin's own account is refused", async () => {
    const { ChatbotXException } = await import("@chatbotx.io/business/errors")
    mocks.connectViaInvite.mockRejectedValue(
      new ChatbotXException("admin", "helperIsPageAdmin"),
    )
    await expect(completeCommentHelperInvite(inviteInput)).resolves.toBe(
      "helperIsPageAdmin",
    )
  })
})
