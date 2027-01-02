// @vitest-environment node
import { issueCommand } from "@chatbotx.io/database/partials"
import { call } from "@orpc/server"
import { expect, test, vi } from "vitest"
import { intelligenceIssuesPrivate } from "@/features/conversation-intelligence/api/private-issues"
import { intelligenceIssuesPublic } from "@/features/conversation-intelligence/api/public-issues"

const command = vi.hoisted(() => vi.fn())
vi.mock("@chatbotx.io/business", () => ({ customerIssueService: { command } }))
vi.mock("@/lib/public-api/member-scope", () => ({
  conversationScopeForCaller: async () => undefined,
}))
vi.mock("@/features/conversation-intelligence/lib/operations", () => ({
  manualActor: () => "member:3",
  intelligenceCapabilities: () => ({ canEdit: true, canVerify: true }),
}))
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: ({ next }: { next: () => unknown }) => next(),
}))
vi.mock("@/orpc", async () => {
  const { os } = await import("@orpc/server")
  const base = os.use(({ next }) =>
    next({ context: { workspace: { id: "1" }, workspaceMember: {} } }),
  )
  return { authorizedAPI: base, workspaceTokenAuthAPIForScope: () => base }
})
test.each(
  issueCommand.shape.command.options,
)("private and public %s reach the same strict business parser", async (action) => {
  command.mockImplementation((_access, raw) => {
    issueCommand.parse(raw)
    return { issueId: "4", commitmentId: null, eventId: "5", reused: false }
  })
  const context = { headers: new Headers() }
  const input = {
    id: "2",
    command: action,
    operationId: "00112233-4455-4677-8899-aabbccddeeff",
    issueId: "4",
    expectedVersion: 1,
    targetId: null,
    targetVersion: null,
    occurrenceIds: [],
    commitmentIds: [],
    commitmentId: null,
    reviewId: null,
    acceptMatch: null,
    title: null,
    state: null,
    outcome: null,
    priority: null,
    reason: "Approved",
    evidence: null,
  }
  await call(intelligenceIssuesPublic.commandIssue, input, { context })
  const args = command.mock.lastCall
  await call(
    intelligenceIssuesPrivate.commandIssue,
    { ...input, workspaceId: "1" },
    { context },
  )
  expect(command.mock.lastCall).toEqual(args)
  expect(args?.[0]).toMatchObject({ workspaceId: "1", conversationId: "2" })
  expect(args?.[1]).not.toHaveProperty("workspaceId")
  const extra = { ...input, workspaceId: "1", malformed: true }
  await expect(
    call(intelligenceIssuesPrivate.commandIssue, extra, { context }),
  ).rejects.toMatchObject({ status: 400 })
})
