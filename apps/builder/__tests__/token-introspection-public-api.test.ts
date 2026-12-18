import { beforeEach, describe, expect, test, vi } from "vitest"

type RouteConfig = {
  method: string
  path: string
  summary: string
  tags: string[]
}

type CapturedProcedure = {
  route: RouteConfig
  handler?: (...args: any[]) => any
}

const { workspaceTokenAuthAPIForScope, capturedProcedures } = vi.hoisted(() => {
  const capturedProcedures: CapturedProcedure[] = []

  const makeProcedure = (route: RouteConfig) => {
    const record: CapturedProcedure = { route }
    capturedProcedures.push(record)

    const chain = {
      input: vi.fn(() => chain),
      output: vi.fn(() => chain),
      errors: vi.fn(() => chain),
      handler: vi.fn((fn: (...args: any[]) => any) => {
        record.handler = fn
        return { handler: fn }
      }),
    }
    return chain
  }

  const workspaceTokenAuthAPI = {
    route: vi.fn((config: RouteConfig) => makeProcedure(config)),
  }

  return {
    workspaceTokenAuthAPIForScope: vi.fn(
      (_scope: string) => workspaceTokenAuthAPI,
    ),
    capturedProcedures,
  }
})

vi.mock("@/orpc", () => ({ workspaceTokenAuthAPIForScope }))

vi.mock("@chatbotx.io/business", () => ({
  quotaEnforcementService: {},
  userQuotaService: {},
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  BROADCAST_PLAN_LIMIT_CODE: "broadcastPlanLimit",
  ChatbotXException: class extends Error {},
}))

await import("@/features/token/api/public")

const findProcedure = (method: string, path: string) => {
  const found = capturedProcedures.find(
    (p) => p.route.method === method && p.route.path === path,
  )
  if (!found) {
    throw new Error(`No procedure registered for ${method} ${path}`)
  }
  return found
}

const scopeArgAtImport = workspaceTokenAuthAPIForScope.mock.calls[0]?.[0]

beforeEach(() => {
  vi.clearAllMocks()
})

test("registers the token public router under the contacts scope", () => {
  // `channels`/`integrations` let a connect-links-only account token
  // introspect itself.
  expect(scopeArgAtImport).toEqual(["contacts", "channels", "integrations"])
})

describe("GET /v1/token", () => {
  const procedure = findProcedure("GET", "/v1/token")

  test("returns the calling token's workspace id, permission, and scopes", async () => {
    const result = await procedure.handler?.({
      context: {
        workspace: { id: "workspace-1" },
        apiToken: {
          id: "token-1",
          workspaceId: "workspace-1",
          permission: "full",
          scopes: ["contacts", "automation"],
          isDefault: false,
        },
      },
    })

    expect(result).toEqual({
      workspaceId: "workspace-1",
      permission: "full",
      canDelete: true,
      scopes: ["contacts", "automation"],
      principal: { credentialType: "workspace_token" },
    })
  })

  test("reports a verified OAuth principal", async () => {
    const result = await procedure.handler?.({
      context: {
        workspace: { id: "workspace-1" },
        apiToken: {
          id: "oauth:client-1:user-1",
          workspaceId: "workspace-1",
          permission: "full",
          scopes: null,
          isDefault: false,
        },
        oauthPrincipal: {
          audience: "https://app.example.com/mcp/openai",
          clientId: "client-1",
          issuer: "https://app.example.com",
          subject: "user-1",
        },
      },
    })

    expect(result).toMatchObject({
      principal: {
        audience: "https://app.example.com/mcp/openai",
        clientId: "client-1",
        credentialType: "oauth",
        issuer: "https://app.example.com",
        subject: "user-1",
      },
    })
  })

  test("reports a read_only permission", async () => {
    const result = await procedure.handler?.({
      context: {
        workspace: { id: "workspace-1" },
        apiToken: {
          id: "token-2",
          workspaceId: "workspace-1",
          permission: "read_only",
          scopes: ["contacts"],
          isDefault: false,
        },
      },
    })

    expect(result.permission).toBe("read_only")
  })

  test("reports null scopes as unrestricted rather than an empty list", async () => {
    const result = await procedure.handler?.({
      context: {
        workspace: { id: "workspace-1" },
        apiToken: {
          id: "token-3",
          workspaceId: "workspace-1",
          permission: "full",
          scopes: null,
          isDefault: true,
        },
      },
    })

    expect(result.scopes).toBeNull()
  })

  test.each([
    ["claude", "full", false, false],
    ["claude", "full", undefined, false],
    ["claude", "full", true, true],
    ["claude", "read_only", true, false],
    ["openai", "full", false, true],
    [undefined, "full", false, true],
    [undefined, "read_only", true, false],
  ])("canDelete: %s profile, %s token, setting %s → %s", async (profile, permission, deletesAllowed, canDelete) => {
    const result = await procedure.handler?.({
      context: {
        workspace: {
          id: "workspace-1",
          mcpConnectorDeletesAllowed: deletesAllowed,
        },
        apiToken: { id: "token-4", permission, scopes: null },
        oauthPrincipal: profile && {
          audience: `https://app.example.com/mcp/${profile}`,
        },
      },
    })

    expect(result.canDelete).toBe(canDelete)
  })
})
