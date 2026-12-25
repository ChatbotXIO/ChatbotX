// @vitest-environment node
import { describe, expect, test, vi } from "vitest"

type Middleware = (
  options: { context: unknown; next: () => unknown },
  workspaceId: string,
) => Promise<unknown>

type Captured = {
  route: { method: string; path: string }
  uses: [Middleware, unknown][]
}

const { captured, authorizedAPI } = vi.hoisted(() => {
  const captured: Captured[] = []
  const authorizedAPI = {
    route: (route: Captured["route"]) => {
      const record: Captured = { route, uses: [] }
      captured.push(record)
      const chain: Record<string, unknown> = {}
      chain.use = (middleware: Middleware, mapper: unknown) => {
        record.uses.push([middleware, mapper])
        return chain
      }
      for (const name of ["input", "output", "errors", "handler"]) {
        chain[name] = () => chain
      }
      return chain
    },
  }
  return { captured, authorizedAPI }
})

vi.mock("server-only", () => ({}))
vi.mock("@/orpc", () => ({ authorizedAPI }))
// The real permission middleware runs; only what it imports around it is stubbed.
vi.mock("@chatbotx.io/business", () => ({
  isWorkspaceScheduledForDeletion: vi.fn(),
  resolveWorkspaceAccess: vi.fn(),
  workspaceMemberService: {},
}))
vi.mock("@chatbotx.io/business/audit", () => ({ withAuditContext: vi.fn() }))
vi.mock("@/lib/auth/auth", () => ({ auth: {} }))
vi.mock("@/lib/rate-limit/guest-rate-limit", () => ({
  getGuestClientIp: vi.fn(),
}))
vi.mock("@/lib/tenant/request-tenant", () => ({
  canOpenWorkspaceOnHost: vi.fn(),
  resolveRequestTenantId: vi.fn(),
}))
vi.mock("@/lib/workspace/authorize-workspace-access", () => ({
  assertWorkspaceOwnerAccessForMethod: vi.fn(),
}))
vi.mock("@/features/integration-messenger/lib/system-user-connect", () => ({}))
vi.mock("@/features/integration-messenger/lib/own-meta-app", () => ({}))

await import("@/features/integration-messenger/api/system-user-private")

const TOKEN_OPERATIONS = [
  ["POST", "/workspaces/{workspaceId}/messenger/system-user/preview"],
  ["POST", "/workspaces/{workspaceId}/messenger/system-user/session"],
  ["PUT", "/workspaces/{workspaceId}/messenger/{id}/system-user-token"],
] as const

const permissionGate = (method: string, path: string): Middleware => {
  const record = captured.find(
    (entry) => entry.route.method === method && entry.route.path === path,
  )
  const gate = record?.uses[1]?.[0]
  if (!gate) {
    throw new Error(`${method} ${path} has no permission gate`)
  }
  return gate
}

const run = (gate: Middleware, permissions: object) => {
  const next = vi.fn(() => "passed")
  return {
    next,
    result: gate(
      {
        context: {
          user: { id: "user-1" },
          workspaceMember: { permissions },
        },
        next,
      },
      "ws-1",
    ),
  }
}

describe.each(TOKEN_OPERATIONS)("%s %s", (method, path) => {
  test("a member without the super-admin permission is refused before anything runs", async () => {
    const { next, result } = run(permissionGate(method, path), {
      broadcast: true,
      conversations: true,
    })

    await expect(result).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(next).not.toHaveBeenCalled()
  })

  test("a super admin passes", async () => {
    const { next, result } = run(permissionGate(method, path), {
      superAdmin: true,
    })

    await expect(result).resolves.toBe("passed")
    expect(next).toHaveBeenCalledTimes(1)
  })
})
