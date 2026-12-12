import { beforeEach, describe, expect, test, vi } from "vitest"

type Handler = (args: { input: Record<string, unknown> }) => Promise<unknown>

const { authorizedAPI, handlersByPath, memberGuards } = vi.hoisted(() => {
  const handlersByPath: Record<string, Handler> = {}
  const memberGuards: string[] = []
  const makeProcedure = () => {
    let currentPath: string | undefined
    const procedure = {
      route: (config: { path: string }) => {
        currentPath = config.path
        return procedure
      },
      input: () => procedure,
      use: (_middleware: unknown, workspaceOf: (input: object) => string) => {
        if (currentPath) {
          memberGuards.push(
            `${currentPath}:${workspaceOf({ workspaceId: "ws-1" })}`,
          )
        }
        return procedure
      },
      output: () => procedure,
      handler: (handler: Handler) => {
        if (currentPath) {
          handlersByPath[currentPath] = handler
        }
        return { handler }
      },
    }
    return procedure
  }
  return {
    authorizedAPI: {
      route: (config: { path: string }) => makeProcedure().route(config),
    },
    handlersByPath,
    memberGuards,
  }
})

const mocks = vi.hoisted(() => ({ listWebsiteSources: vi.fn() }))

vi.mock("@/orpc", () => ({ authorizedAPI }))
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: vi.fn(),
}))
vi.mock("@chatbotx.io/business", () => ({
  conversationService: {},
  tagService: {},
}))
vi.mock("@/lib/public-api/member-scope", () => ({
  assertConversationAccessForCaller: vi.fn(),
}))
vi.mock("@/features/contacts/permissions", () => ({
  canViewContactEmailAndPhone: vi.fn(),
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
  () => ({ listWebsiteSources: mocks.listWebsiteSources }),
)

await import("@/features/conversations/api/private")
const { listWebsiteSourcesPrivateRequest } = await import(
  "@/features/conversations/schema/website-sources"
)

const PATH = "/workspaces/{workspaceId}/conversations/website-sources"

beforeEach(() => {
  vi.clearAllMocks()
})

describe("listWebsiteSourcesAuthenticatedAPI", () => {
  test("is behind the workspace membership guard, keyed by the path's workspace", () => {
    expect(memberGuards).toContain(`${PATH}:ws-1`)
  })

  test("lists the path's workspace with the same query as the public route", async () => {
    const page = { data: [], nextCursor: null }
    mocks.listWebsiteSources.mockResolvedValue(page)
    const input = {
      workspaceId: "ws-1",
      referenceType: "webPage",
      search: "https://a.test/",
      cursor: "c",
      perPage: 5,
    }

    await expect(handlersByPath[PATH]?.({ input })).resolves.toBe(page)

    expect(mocks.listWebsiteSources).toHaveBeenCalledWith(input)
  })
})

describe("listWebsiteSourcesPrivateRequest boundaries", () => {
  const parse = (extra: Record<string, unknown>) =>
    listWebsiteSourcesPrivateRequest.safeParse({
      workspaceId: "1",
      referenceType: "webPage",
      ...extra,
    })

  test.each([
    [{ perPage: 1 }, true],
    [{ perPage: 100 }, true],
    [{ perPage: 101 }, false],
    [{ perPage: 0 }, false],
    [{ perPage: -1 }, false],
    [{ perPage: 1.5 }, false],
    [{ perPage: null }, true],
    [{ search: "x".repeat(400) }, true],
    [{ search: "x".repeat(401) }, false],
    [{ referenceType: "flow" }, false],
    [{ referenceType: "" }, false],
    [{ workspaceId: "9".repeat(18) }, true],
    [{ workspaceId: "9".repeat(19) }, false],
    [{ workspaceId: "" }, false],
    [{ workspaceId: "-1" }, false],
  ])("%j is accepted: %s", (extra, accepted) => {
    expect(parse(extra).success).toBe(accepted)
  })
})
