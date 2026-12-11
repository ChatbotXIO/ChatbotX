// @vitest-environment node

import { encodeAwaitingApprovalCursor } from "@chatbotx.io/utils/social-post"
import { beforeEach, describe, expect, test, vi } from "vitest"

type Handler = (args: unknown) => Promise<unknown>
type Captured = {
  handler?: Handler
  input?: { safeParse: (value: unknown) => { success: boolean } }
  method: string
  path: string
  use: unknown[]
}

const mocks = vi.hoisted(() => ({
  awaiting: vi.fn(),
  privateRoutes: [] as Captured[],
  publicRoutes: [] as Captured[],
}))

vi.mock("@chatbotx.io/business", () => ({
  aiSeriesService: {},
  resolveDestinations: vi.fn(),
  resolvePostAiModel: vi.fn(),
  socialPostApprovalService: { listAwaiting: mocks.awaiting },
}))
vi.mock("@/lib/workspace-quota", () => ({ assertWorkspaceNotBlocked: vi.fn() }))
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: { kind: "authorized" },
  workspacePermissionMiddleware: (key: string) => ({ key, kind: "permission" }),
}))
vi.mock("@/lib/orpc/orpc-error-helper", () => ({
  possibleErrorsOnChangingAiSeries: {},
  possibleErrorsOnFindingResource: {},
  possibleErrorsOnListingResource: {},
}))
vi.mock("@/orpc", () => {
  const makeProcedure = (
    config: { method: string; path: string },
    into: Captured[],
  ) => {
    const entry: Captured = {
      method: config.method,
      path: config.path,
      use: [],
    }
    const chain = {
      errors: vi.fn(() => chain),
      handler: vi.fn((handler: Handler) => {
        entry.handler = handler
        return { handler }
      }),
      input: vi.fn((schema: Captured["input"]) => {
        entry.input = schema
        return chain
      }),
      output: vi.fn(() => chain),
      use: vi.fn((middleware: unknown) => {
        entry.use.push(middleware)
        return chain
      }),
    }
    into.push(entry)
    return chain
  }
  return {
    authorizedAPI: {
      route: (config: { method: string; path: string }) =>
        makeProcedure(config, mocks.privateRoutes),
    },
    workspaceTokenAuthAPIForScope: () => ({
      route: (config: { method: string; path: string }) =>
        makeProcedure(config, mocks.publicRoutes),
    }),
  }
})

await import("@/features/social-posts/api/ai-series-private")
await import("@/features/social-posts/api/ai-series-public")

const privateList = mocks.privateRoutes.find((entry) =>
  entry.path.endsWith("/social-posts/ai/waiting"),
)
const publicList = mocks.publicRoutes.find(
  (entry) => entry.path === "/v1/posts/ai/waiting",
)

const slot = "2026-03-10T02:00:00.000Z"
// The opaque cursors a response hands out: the CLI and MCP send them back as one plain query string.
const cursorOf = (at: string, id: string) =>
  encodeAwaitingApprovalCursor(new Date(at), id)
const page = {
  items: [{ id: "101" }],
  nextCursor: { approvalSlotAt: new Date(slot), id: "101" },
}

beforeEach(() => {
  mocks.awaiting.mockReset()
  mocks.awaiting.mockResolvedValue(page)
})

describe("listing the posts that wait for approval", () => {
  test("the session procedure sits behind the workspace check and the Posts permission", () => {
    expect(privateList?.method).toBe("GET")
    expect(privateList?.use).toEqual([
      { kind: "authorized" },
      { key: "broadcast", kind: "permission" },
    ])
  })

  test("both procedures read the same service, in the caller's workspace, and answer the cursor as text", async () => {
    const input = {
      cursor: cursorOf(slot, "100"),
      limit: 20,
      state: "expired",
    }

    const fromSession = await privateList?.handler?.({
      context: { workspace: { id: "ws-1" } },
      input: { ...input, workspaceId: "ws-1" },
    })
    const fromToken = await publicList?.handler?.({
      context: { workspace: { id: "ws-1" } },
      input,
    })

    const wire = {
      items: [{ id: "101" }],
      nextCursor: cursorOf(slot, "101"),
    }
    expect(fromSession).toEqual(wire)
    expect(fromToken).toEqual(wire)
    expect(mocks.awaiting).toHaveBeenCalledTimes(2)
    for (const [call] of mocks.awaiting.mock.calls) {
      expect(call).toEqual({
        cursor: { approvalSlotAt: new Date(slot), id: "100" },
        limit: 20,
        state: "expired",
        workspaceId: "ws-1",
      })
    }
  })

  test("a page is bounded and the state is one of the two waiting ones", () => {
    const parse = publicList?.input?.safeParse
    expect(parse?.({}).success).toBe(true)
    expect(parse?.({ limit: 100 }).success).toBe(true)
    expect(parse?.({ limit: 101 }).success).toBe(false)
    expect(parse?.({ limit: 0 }).success).toBe(false)
    expect(parse?.({ state: "approved" }).success).toBe(false)
    expect(
      parse?.({ cursor: { approvalSlotAt: "soon", id: "1" } }).success,
    ).toBe(false)
  })

  test("the real request schema reads what a CLI sends, every parameter a plain string", async () => {
    const { listAwaitingApprovalRequest } = await import(
      "@/features/social-posts/schema"
    )
    const cursor = cursorOf(slot, "12")

    const parsed = listAwaitingApprovalRequest.safeParse({
      cursor,
      limit: "20",
      state: "expired",
    })

    expect(parsed.success).toBe(true)
    expect(parsed.data).toEqual({ cursor, limit: 20, state: "expired" })
  })

  test("a cursor nobody issued is refused with a Fix message, never read as a position", async () => {
    const { listAwaitingApprovalRequest } = await import(
      "@/features/social-posts/schema"
    )

    for (const cursor of [
      "not-a-cursor",
      encodeAwaitingApprovalCursor(new Date(slot), "9223372036854775808"),
    ]) {
      const parsed = listAwaitingApprovalRequest.safeParse({ cursor })
      expect(parsed.success).toBe(false)
      expect(parsed.error?.issues[0]?.message).toContain("Fix:")
    }
  })
})
