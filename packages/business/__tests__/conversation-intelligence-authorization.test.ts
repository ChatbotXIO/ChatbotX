import type { ConversationEpisodeModel } from "@chatbotx.io/database/types"
import { beforeEach, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  token: vi.fn(),
  account: vi.fn(),
  workspace: vi.fn(),
  user: vi.fn(),
  membership: vi.fn(),
  access: vi.fn(),
  resolve: vi.fn(),
  allows: vi.fn(),
  conversation: vi.fn(),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  conversationIntelligenceRepository: {
    manualToken: mocks.token,
    manualAccountToken: mocks.account,
  },
}))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { findForAuth: mocks.workspace },
}))
vi.mock("../src/user/service", () => ({
  userService: { findNameAndEmail: mocks.user },
}))
vi.mock("../src/workspace-member/service", () => ({
  workspaceMemberService: { findMembership: mocks.membership },
}))
vi.mock("../src/workspace-support-access/resolve-access", () => ({
  resolveWorkspaceAccess: mocks.access,
}))
vi.mock("../src/conversation/member-scope", () => ({
  conversationMemberScope: { resolve: mocks.resolve, allows: mocks.allows },
}))
vi.mock("../src/conversation/service", () => ({
  conversationService: { findBy: mocks.conversation },
}))

import { manualIntelligenceAuthorized } from "../src/conversation-intelligence/authorization"

const episode = (actor: string) =>
  ({
    workspaceId: "1",
    conversationId: "2",
    manualRequest: { actor },
  }) as ConversationEpisodeModel
beforeEach(() => {
  vi.clearAllMocks()
  mocks.token.mockResolvedValue({ permission: "full", scopes: ["inbox"] })
  mocks.account.mockResolvedValue({
    userId: "5",
    permission: "full",
    scopes: ["workspace_data"],
    expiresAt: null,
  })
  mocks.workspace.mockResolvedValue({ ownerId: "5" })
  mocks.user.mockResolvedValue({ email: "local@example.test" })
  mocks.access.mockResolvedValue({ member: { role: "owner", permissions: {} } })
  mocks.conversation.mockResolvedValue({ id: "2" })
  mocks.allows.mockReturnValue(true)
})
test("rejects malformed principals", async () => {
  expect(await manualIntelligenceAuthorized(episode("bad"))).toBe(false)
  expect(await manualIntelligenceAuthorized(episode("other:12"))).toBe(false)
})
test("requires a current full token with inbox scope", async () => {
  expect(await manualIntelligenceAuthorized(episode("token:12"))).toBe(true)
  mocks.token.mockResolvedValue({ permission: "full", scopes: null })
  expect(await manualIntelligenceAuthorized(episode("token:12"))).toBe(true)
  mocks.token.mockResolvedValue({ permission: "read_only", scopes: ["inbox"] })
  expect(await manualIntelligenceAuthorized(episode("token:12"))).toBe(false)
  mocks.token.mockResolvedValue(null)
  expect(await manualIntelligenceAuthorized(episode("token:12"))).toBe(false)
})
test("account tokens require ownership, expiry and workspace_data", async () => {
  expect(await manualIntelligenceAuthorized(episode("account:12"))).toBe(true)
  mocks.account.mockResolvedValue({
    userId: "5",
    permission: "full",
    scopes: ["workspace_data"],
    expiresAt: new Date(0),
  })
  expect(await manualIntelligenceAuthorized(episode("account:12"))).toBe(false)
  mocks.account.mockResolvedValue({
    userId: "6",
    permission: "full",
    scopes: ["workspace_data"],
    expiresAt: new Date(Date.now() + 1000),
  })
  expect(await manualIntelligenceAuthorized(episode("account:12"))).toBe(false)
  mocks.account.mockResolvedValue(null)
  expect(await manualIntelligenceAuthorized(episode("account:12"))).toBe(false)
})
test("membership and conversation access are both rechecked", async () => {
  expect(await manualIntelligenceAuthorized(episode("member:12"))).toBe(true)
  mocks.allows.mockReturnValue(false)
  expect(await manualIntelligenceAuthorized(episode("member:12"))).toBe(false)
  mocks.access.mockResolvedValue(null)
  expect(await manualIntelligenceAuthorized(episode("member:12"))).toBe(false)
  mocks.user.mockResolvedValue(null)
  expect(await manualIntelligenceAuthorized(episode("member:12"))).toBe(false)
})
