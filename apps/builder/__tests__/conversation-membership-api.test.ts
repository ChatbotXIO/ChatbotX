// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"
import type { ZodType } from "zod"

/**
 * The private membership endpoint (`POST /workspaces/{workspaceId}/conversations/membership`)
 * as a procedure: the workspace guard keys on the path's workspace, the schema
 * bounds the id list before anything runs, and the handler hands the service
 * the filters (not the ids or the workspace), the deduplication left to the
 * service, and the contact-info access of the caller.
 */

type Handler = (args: {
  input: Record<string, unknown>
  context: { workspaceMember: { permissions: Record<string, boolean> } }
}) => Promise<unknown>

const { authorizedAPI, captured } = vi.hoisted(() => {
  const captured: {
    input?: unknown
    handler?: unknown
    guardWorkspace?: string
  } = {}
  const MEMBERSHIP_PATH = "/workspaces/{workspaceId}/conversations/membership"
  const makeProcedure = (path: string) => {
    const isMembership = path === MEMBERSHIP_PATH
    const procedure = {
      input: (schema: unknown) => {
        if (isMembership) {
          captured.input = schema
        }
        return procedure
      },
      use: (_middleware: unknown, workspaceOf: (input: object) => string) => {
        if (isMembership) {
          captured.guardWorkspace = workspaceOf({ workspaceId: "ws-from-path" })
        }
        return procedure
      },
      output: () => procedure,
      handler: (handler: unknown) => {
        if (isMembership) {
          captured.handler = handler
        }
        return { handler }
      },
    }
    return procedure
  }
  return {
    captured,
    authorizedAPI: {
      route: (config: { path: string }) => makeProcedure(config.path),
    },
  }
})

const mocks = vi.hoisted(() => ({ listInboxMembership: vi.fn() }))

vi.mock("@/orpc", () => ({ authorizedAPI }))
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: vi.fn(),
}))
vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listInboxMembership: mocks.listInboxMembership,
}))
vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: vi.fn(),
}))
vi.mock("@/lib/public-api/member-scope", () => ({
  assertConversationAccessForCaller: vi.fn(),
}))
vi.mock("@/lib/workspace-quota", () => ({ assertWorkspaceNotBlocked: vi.fn() }))
vi.mock(
  "../src/features/conversations/queries/list-conversations.query",
  () => ({ findConversation: vi.fn(), listConversations: vi.fn() }),
)
vi.mock("../src/features/conversations/queries/get-post-details.query", () => ({
  getPostDetailsQuery: vi.fn(),
}))
vi.mock(
  "../src/features/conversations/queries/list-participants.query",
  () => ({ listConversationParticipants: vi.fn() }),
)
vi.mock(
  "../src/features/conversations/queries/list-website-sources.query",
  () => ({ listWebsiteSources: vi.fn() }),
)

await import("@/features/conversations/api/private")

const schema = captured.input as ZodType
const handler = captured.handler as Handler
const idList = (count: number) =>
  Array.from({ length: count }, (_, index) => String(index + 1))
const parse = (conversationIds: unknown) =>
  schema.safeParse({ workspaceId: "1", conversationIds })

const memberWith = (permissions: Record<string, boolean>) => ({
  workspaceMember: { permissions },
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listInboxMembership.mockResolvedValue([])
})

describe("recheckConversationMembershipAuthenticatedAPI", () => {
  test("is guarded by the workspace of the path", () => {
    expect(captured.guardWorkspace).toBe("ws-from-path")
  })

  test("membership enforces 1..50 before deduplication", () => {
    expect(parse(idList(1)).success).toBe(true)
    expect(parse(idList(50)).success).toBe(true)
    expect(parse([]).success).toBe(false)
    expect(parse(idList(51)).success).toBe(false)
    // The cap counts what was sent: duplicates do not make room for more.
    expect(parse(Array.from({ length: 51 }, () => "7")).success).toBe(false)
    expect(parse(Array.from({ length: 50 }, () => "7")).success).toBe(true)
  })

  test("the service gets the ids as sent (it deduplicates and truncates) and the filters without them", async () => {
    await handler({
      input: {
        workspaceId: "ws-1",
        conversationIds: ["3", "3", "4"],
        tagIds: ["9"],
        replyState: "unreplied",
      },
      context: memberWith({ emailAndPhone: true }),
    })

    expect(mocks.listInboxMembership).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      filters: { tagIds: ["9"], replyState: "unreplied" },
      conversationIds: ["3", "3", "4"],
      access: { includeEmailAndPhone: true },
    })
  })

  test.each([
    ["a member without the permission", {}, false],
    ["a member with it", { emailAndPhone: true }, true],
    ["a super admin", { superAdmin: true }, true],
  ])("contact-info access of %s is %s, as the private list", async (_label, permissions, expected) => {
    await handler({
      input: { workspaceId: "ws-1", conversationIds: ["1"] },
      context: memberWith(permissions),
    })

    expect(mocks.listInboxMembership).toHaveBeenCalledWith(
      expect.objectContaining({ access: { includeEmailAndPhone: expected } }),
    )
  })

  test("the answer is the service rows wrapped in data, with no cursor or paging", async () => {
    const rows = [{ id: "3", lastActivityAt: null, contactRepliedAt: null }]
    mocks.listInboxMembership.mockResolvedValue(rows)

    await expect(
      handler({
        input: { workspaceId: "ws-1", conversationIds: ["3"] },
        context: memberWith({}),
      }),
    ).resolves.toEqual({ data: rows })
  })

  test("a conversation id above the 18-digit bound is refused by the schema", () => {
    expect(parse(["9".repeat(19)]).success).toBe(false)
    expect(parse(["9".repeat(18)]).success).toBe(true)
  })

  test("a missing workspace is refused and the workspace is never taken from the ids", () => {
    expect(schema.safeParse({ conversationIds: ["1"] }).success).toBe(false)
  })

  test("a conflicting filter pair is refused with the filter's own field", () => {
    const result = schema.safeParse({
      workspaceId: "1",
      conversationIds: ["1"],
      tagIds: ["1"],
      excludeTagIds: ["1"],
    })

    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.path[0])).toContain(
      "excludeTagIds",
    )
  })
})
