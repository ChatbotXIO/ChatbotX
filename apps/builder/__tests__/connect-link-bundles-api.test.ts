// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

type RouteConfig = {
  method: string
  path: string
  successStatus?: number
}
type PublicContext = {
  workspace: { id: string }
  apiToken: {
    id: string
    permission: "full" | "read_only"
    scopes: string[] | null
  }
  resHeaders: Headers
}
type PrivateContext = {
  workspace: { id: string }
  user: { id: string }
  resHeaders: Headers
}
type Handler<Context> = (args: {
  context: Context
  input: object
}) => Promise<unknown>
type Gate = { name: string; key?: string }

// Each router registers its procedures in its own registry, keyed by "METHOD path".
const {
  publicRoutes,
  privateRoutes,
  gates,
  permissionMiddleware,
  workspaceTokenAuthAPIForScope,
} = vi.hoisted(() => {
  const publicRoutes = new Map<
    string,
    { route: RouteConfig; handler: Handler<PublicContext> }
  >()
  const privateRoutes = new Map<
    string,
    { route: RouteConfig; handler: Handler<PrivateContext> }
  >()
  const gates = new Map<string, Gate[]>()
  const makePublicApi = () => ({
    route: (route: RouteConfig) => {
      const chain = {
        input: () => chain,
        output: () => chain,
        errors: () => chain,
        handler: (handler: Handler<PublicContext>) => {
          publicRoutes.set(`${route.method} ${route.path}`, { route, handler })
          return { handler }
        },
      }
      return chain
    },
  })
  return {
    publicRoutes,
    privateRoutes,
    gates,
    permissionMiddleware: vi.fn((key: string) => ({
      name: "permission",
      key,
    })),
    workspaceTokenAuthAPIForScope: vi.fn((_scope: string[]) => makePublicApi()),
  }
})

const service = vi.hoisted(() => ({
  create: vi.fn(),
  get: vi.fn(),
  getBundle: vi.fn(),
  list: vi.fn(),
  listAccounts: vi.fn(),
  update: vi.fn(),
  rotate: vi.fn(),
  revoke: vi.fn(),
  revealToken: vi.fn(),
}))
const connectable = vi.hoisted(() => ({
  resolve: vi.fn(),
  candidates: vi.fn(),
}))
const origin = vi.hoisted(() => ({ resolve: vi.fn() }))

vi.mock("@/orpc", () => ({
  workspaceTokenAuthAPIForScope,
  authorizedAPI: {
    route: (route: RouteConfig) => {
      const used: Gate[] = []
      const chain = {
        input: () => chain,
        output: () => chain,
        use: (middleware: Gate) => {
          used.push(middleware)
          return chain
        },
        handler: (handler: Handler<PrivateContext>) => {
          const key = `${route.method} ${route.path}`
          privateRoutes.set(key, { route, handler })
          gates.set(key, used)
          return { handler }
        },
      }
      return chain
    },
  },
}))
vi.mock("@/middlewares/auth", () => ({
  workspaceAuthorizedMidddleware: { name: "workspace" },
  workspacePermissionMiddleware: permissionMiddleware,
}))
vi.mock("@/lib/orpc/orpc-error-helper", () => ({
  possibleErrorsOnCreatingConnectLinkBundle: {},
  possibleErrorsOnEditingConnectLinkBundle: {},
  possibleErrorsOnFindingResource: {},
  possibleErrorsOnListingResource: {},
  possibleErrorsOnRevokingConnectLinkBundle: {},
}))
vi.mock("@chatbotx.io/business/connect-link-bundle", () => ({
  connectLinkBundleService: service,
}))
vi.mock("@/lib/platform-credential-owner", () => ({
  resolveOwnerForWorkspace: vi.fn(async () => "owner-1"),
}))
vi.mock("../src/features/connect-links/lib/connect-link-url", () => ({
  resolveConnectLinkOrigin: origin.resolve,
}))
vi.mock("../src/features/connect-links/lib/connectable-link-providers", () => ({
  resolveConnectableLinkProviders: connectable.resolve,
  resolveLinkProviderCandidates: connectable.candidates,
}))
vi.mock("@chatbotx.io/connections", () => ({
  CONNECTION_REGISTRY: {
    messenger: { provider: { kind: "channel" } },
    instagram: { provider: { kind: "channel" } },
    tiktok: { provider: { kind: "channel" } },
    shopify: { provider: { kind: "integration" } },
  },
}))

await import("../src/features/connect-links/api/bundle-public")
await import("../src/features/connect-links/api/bundle-private")

const NOW = new Date("2026-12-28T10:00:00Z")
const bundleView = (bundle: Record<string, unknown>) => ({
  bundle: {
    id: "b1",
    workspaceId: "ws-1",
    name: "Spring",
    revision: 3,
    expiresAt: null,
    createdAt: NOW,
    // Must never reach a response.
    issuerUserId: "u1",
    ...bundle,
  },
  status: "active",
  connectedAccountCount: 2,
})

beforeEach(() => {
  vi.clearAllMocks()
  origin.resolve.mockResolvedValue("https://app.test")
})

describe("public API (connectLinkBundles)", () => {
  const view = (overrides: Record<string, unknown> = {}) =>
    bundleView({
      providers: ["messenger", "instagram"],
      lastOpenedAt: NOW,
      ...overrides,
    })

  const scopeAtImport = workspaceTokenAuthAPIForScope.mock.calls[0]?.[0]

  const fullContext = (
    overrides: Partial<PublicContext["apiToken"]> = {},
  ): PublicContext => ({
    workspace: { id: "ws-1" },
    apiToken: { id: "12", permission: "full", scopes: null, ...overrides },
    resHeaders: new Headers(),
  })

  const call = (
    key: string,
    input: object,
    context: PublicContext = fullContext(),
  ) => {
    const procedure = publicRoutes.get(key)
    if (!procedure) {
      throw new Error(`No procedure for ${key}`)
    }
    return procedure.handler({ context, input })
  }

  const CREATE = "POST /v1/connect-link-bundles"
  const LIST = "GET /v1/connect-link-bundles"
  const GET = "GET /v1/connect-link-bundles/{id}"
  const ACCOUNTS = "GET /v1/connect-link-bundles/{id}/accounts"
  const UPDATE = "PUT /v1/connect-link-bundles/{id}"
  const ROTATE = "POST /v1/connect-link-bundles/{id}/rotate"
  const REVOKE = "DELETE /v1/connect-link-bundles/{id}"

  const integrationsOnly = { scopes: ["integrations"] }

  beforeEach(() => {
    connectable.resolve.mockResolvedValue(["messenger", "instagram", "tiktok"])
    service.get.mockResolvedValue(view())
    service.getBundle.mockResolvedValue(view().bundle)
  })

  test("every procedure sits under the channels or integrations scope", () => {
    expect(scopeAtImport).toEqual(["channels", "integrations"])
    expect([...publicRoutes.keys()].sort()).toEqual(
      [CREATE, LIST, GET, ACCOUNTS, UPDATE, ROTATE, REVOKE].sort(),
    )
    expect(publicRoutes.get(CREATE)?.route.successStatus).toBe(201)
  })

  describe("create", () => {
    beforeEach(() => {
      service.create.mockResolvedValue({
        view: view(),
        token: "cbx_clb_secret",
      })
    })

    test("omitted providers offer every eligible channel; the url and no-store come back with the issuer recorded", async () => {
      const context = fullContext()
      const result = await call(CREATE, { name: " Spring " }, context)
      expect(service.create).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        name: " Spring ",
        providers: ["messenger", "instagram", "tiktok"],
        eligibleProviders: ["messenger", "instagram", "tiktok"],
        expiresInDays: undefined,
        issuerUserId: null,
        issuerTokenId: "12",
        issuerCredentialId: null,
      })
      expect(result).toMatchObject({
        id: "b1",
        url: "https://app.test/connect-link/cbx_clb_secret",
        revision: 3,
      })
      expect(JSON.stringify(result)).not.toContain("issuer")
      expect(context.resHeaders.get("Cache-Control")).toBe("no-store")
    })

    test("expiresInDays null (until turned off) is passed through, not defaulted", async () => {
      await call(CREATE, { expiresInDays: null })
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({ expiresInDays: null }),
      )
    })

    test("a workspace with no connectable channel gets a clear error, not a validation error", async () => {
      connectable.resolve.mockResolvedValue([])
      await expect(call(CREATE, {})).rejects.toMatchObject({
        code: "connectLinkNoChannelAvailable",
      })
      expect(service.create).not.toHaveBeenCalled()
    })

    test("omitted providers with a token that may use none of the offered channels are forbidden", async () => {
      await expect(
        call(CREATE, {}, fullContext(integrationsOnly)),
      ).rejects.toMatchObject({ code: "FORBIDDEN" })
      expect(service.create).not.toHaveBeenCalled()
    })

    test("an explicit channel is passed with the connectable set so the service can name the ones it rejects", async () => {
      connectable.resolve.mockResolvedValue(["messenger"])
      await call(CREATE, { providers: ["messenger", "tiktok"] })
      expect(service.create).toHaveBeenCalledWith(
        expect.objectContaining({
          providers: ["messenger", "tiktok"],
          eligibleProviders: ["messenger"],
        }),
      )
    })

    test("a listed channel the token is not authorized for is forbidden and nothing is created", async () => {
      await expect(
        call(
          CREATE,
          { providers: ["messenger"] },
          fullContext(integrationsOnly),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" })
      expect(service.create).not.toHaveBeenCalled()
    })
  })

  describe("an infrastructure failure while resolving the connectable channels", () => {
    test("fails create and get with that error: no link is created and no channel is silently dropped", async () => {
      connectable.resolve.mockRejectedValue(new Error("db down"))

      await expect(call(CREATE, {})).rejects.toThrow("db down")
      await expect(call(GET, { id: "b1" })).rejects.toThrow("db down")
      expect(service.create).not.toHaveBeenCalled()
    })

    test("a failing owner or origin lookup stops create and rotate before anything changes", async () => {
      origin.resolve.mockRejectedValue(new Error("tenant lookup failed"))

      await expect(call(CREATE, {})).rejects.toThrow("tenant lookup failed")
      await expect(
        call(ROTATE, { id: "b1", expectedRevision: 3 }),
      ).rejects.toThrow("tenant lookup failed")
      expect(service.create).not.toHaveBeenCalled()
      expect(service.rotate).not.toHaveBeenCalled()
    })

    test("fails rotate and turn off BEFORE they mutate: an error never answers for a change that committed", async () => {
      connectable.resolve.mockRejectedValue(new Error("db down"))

      await expect(
        call(ROTATE, { id: "b1", expectedRevision: 3 }),
      ).rejects.toThrow("db down")
      await expect(call(REVOKE, { id: "b1" })).rejects.toThrow("db down")
      expect(service.rotate).not.toHaveBeenCalled()
      expect(service.revoke).not.toHaveBeenCalled()
    })
  })

  describe("list", () => {
    test("filters by the token's allowed channels in the query, never returns urls, and pages with the cursor", async () => {
      service.list.mockResolvedValue({ data: [view()], nextCursor: "next-1" })
      const result = await call(
        LIST,
        { cursor: "c0", limit: 10, status: "active" },
        fullContext({ scopes: ["channels"] }),
      )
      const query = service.list.mock.calls[0][0]
      expect(query).toMatchObject({
        workspaceId: "ws-1",
        cursor: "c0",
        limit: 10,
        status: "active",
      })
      expect(query.allowedProviders).toEqual(
        expect.arrayContaining(["messenger", "instagram"]),
      )
      expect(query.allowedProviders).not.toContain("shopify")
      expect(result).toMatchObject({ nextCursor: "next-1" })
      expect(JSON.stringify(result)).not.toContain("url")
      expect(service.revealToken).not.toHaveBeenCalled()
    })

    test("an unrestricted token adds no provider filter", async () => {
      service.list.mockResolvedValue({ data: [], nextCursor: null })
      await call(LIST, { limit: 25 })
      expect(service.list.mock.calls[0][0].allowedProviders).toBeUndefined()
    })

    test("flags a channel the workspace no longer offers", async () => {
      connectable.resolve.mockResolvedValue(["messenger"])
      service.list.mockResolvedValue({ data: [view()], nextCursor: null })
      const result = (await call(LIST, { limit: 25 })) as {
        data: { unavailableProviders: string[] }[]
      }
      expect(result.data[0].unavailableProviders).toEqual(["instagram"])
    })
  })

  describe("get", () => {
    test("a full-access token gets the url of an active link, with no-store", async () => {
      service.revealToken.mockResolvedValue("cbx_clb_secret")
      const context = fullContext()
      await expect(call(GET, { id: "b1" }, context)).resolves.toMatchObject({
        status: "active",
        connectedAccountCount: 2,
        url: "https://app.test/connect-link/cbx_clb_secret",
      })
      // One read of the link (with its count); the token is revealed from that row.
      expect(service.get).toHaveBeenCalledTimes(1)
      expect(service.revealToken).toHaveBeenCalledWith(view().bundle)
      expect(context.resHeaders.get("Cache-Control")).toBe("no-store")
    })

    test("a read-only token never gets the url and the token is not even decrypted", async () => {
      const result = await call(
        GET,
        { id: "b1" },
        fullContext({ permission: "read_only" }),
      )
      expect(result).toMatchObject({ id: "b1", url: null })
      expect(service.revealToken).not.toHaveBeenCalled()
    })

    test("an expired or turned-off link has no url", async () => {
      service.get.mockResolvedValue({ ...view(), status: "expired" })
      service.revealToken.mockResolvedValue(null)
      await expect(call(GET, { id: "b1" })).resolves.toMatchObject({
        status: "expired",
        url: null,
      })
    })

    test("a link with a channel the token is not authorized for is forbidden before any url is read", async () => {
      await expect(
        call(GET, { id: "b1" }, fullContext(integrationsOnly)),
      ).rejects.toMatchObject({ code: "FORBIDDEN" })
      expect(service.revealToken).not.toHaveBeenCalled()
    })

    test("another workspace's link is the service's not found, scoped to the caller's workspace", async () => {
      service.get.mockRejectedValue(new Error("notFound"))
      service.getBundle.mockRejectedValue(new Error("notFound"))
      await expect(call(GET, { id: "x" })).rejects.toThrow("notFound")
      expect(service.get).toHaveBeenCalledWith({ id: "x", workspaceId: "ws-1" })
    })
  })

  describe("listAccounts", () => {
    test("pages the connected accounts of an authorized link", async () => {
      service.listAccounts.mockResolvedValue({
        data: [
          {
            id: "9",
            provider: "messenger",
            connectionId: "c1",
            displayName: "Shop",
            connectedAt: NOW,
          },
        ],
        nextCursor: "9",
      })
      const result = await call(ACCOUNTS, { id: "b1", cursor: "20", limit: 5 })
      expect(service.listAccounts).toHaveBeenCalledWith({
        bundle: view().bundle,
        before: "20",
        limit: 5,
      })
      // Authorization reads the row alone: no count, no second read.
      expect(service.getBundle).toHaveBeenCalledTimes(1)
      expect(service.get).not.toHaveBeenCalled()
      expect(result).toEqual({
        data: [
          {
            id: "9",
            provider: "messenger",
            connectionId: "c1",
            displayName: "Shop",
            connectedAt: NOW.toISOString(),
          },
        ],
        nextCursor: "9",
      })
    })

    test("a link the token is not authorized for lists nothing", async () => {
      await expect(
        call(ACCOUNTS, { id: "b1", limit: 25 }, fullContext(integrationsOnly)),
      ).rejects.toMatchObject({ code: "FORBIDDEN" })
      expect(service.listAccounts).not.toHaveBeenCalled()
    })
  })

  describe("update", () => {
    test("renames and replaces channels with the caller's revision", async () => {
      service.update.mockResolvedValue(view({ revision: 4 }))
      const result = await call(UPDATE, {
        id: "b1",
        name: "Summer",
        providers: ["messenger"],
        expectedRevision: 3,
      })
      expect(service.update).toHaveBeenCalledWith({
        id: "b1",
        workspaceId: "ws-1",
        expectedRevision: 3,
        name: "Summer",
        providers: ["messenger"],
        eligibleProviders: ["messenger", "instagram", "tiktok"],
      })
      expect(result).toMatchObject({ revision: 4 })
      expect(result).not.toHaveProperty("url")
      expect(service.getBundle).toHaveBeenCalledTimes(1)
      expect(service.get).not.toHaveBeenCalled()
    })

    test("a stale revision surfaces as the service's 409", async () => {
      service.update.mockRejectedValue(
        Object.assign(new Error("stale"), { code: "connectLinkBundleStale" }),
      )
      await expect(
        call(UPDATE, { id: "b1", name: "x", expectedRevision: 1 }),
      ).rejects.toMatchObject({ code: "connectLinkBundleStale" })
    })

    test("adding a channel the token is not authorized for is forbidden", async () => {
      service.getBundle.mockResolvedValue(
        view({ providers: ["messenger"] }).bundle,
      )
      await expect(
        call(
          UPDATE,
          {
            id: "b1",
            providers: ["messenger", "shopify"],
            expectedRevision: 3,
          },
          fullContext({ scopes: ["channels"] }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" })
      expect(service.update).not.toHaveBeenCalled()
    })

    test("a link with a channel the token is not authorized for cannot be edited", async () => {
      await expect(
        call(
          UPDATE,
          { id: "b1", name: "x", expectedRevision: 3 },
          fullContext(integrationsOnly),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" })
    })
  })

  describe("rotate", () => {
    test("returns the new url with no-store and passes the caller's revision", async () => {
      service.rotate.mockResolvedValue({
        view: view({ revision: 4 }),
        token: "cbx_clb_new",
      })
      const context = fullContext()
      await expect(
        call(ROTATE, { id: "b1", expectedRevision: 3 }, context),
      ).resolves.toMatchObject({
        revision: 4,
        url: "https://app.test/connect-link/cbx_clb_new",
      })
      expect(service.rotate).toHaveBeenCalledWith({
        id: "b1",
        workspaceId: "ws-1",
        expectedRevision: 3,
      })
      expect(context.resHeaders.get("Cache-Control")).toBe("no-store")
    })

    test("a turned-off link's 410 and an unauthorized link's 403 both stop the rotation", async () => {
      service.rotate.mockRejectedValue(
        Object.assign(new Error("gone"), { code: "connectLinkUnavailable" }),
      )
      await expect(
        call(ROTATE, { id: "b1", expectedRevision: 3 }),
      ).rejects.toMatchObject({ code: "connectLinkUnavailable" })
      service.rotate.mockClear()
      await expect(
        call(
          ROTATE,
          { id: "b1", expectedRevision: 3 },
          fullContext(integrationsOnly),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" })
      expect(service.rotate).not.toHaveBeenCalled()
    })
  })

  describe("revoke", () => {
    test("turns the link off and returns it without a url", async () => {
      service.revoke.mockResolvedValue({ ...view(), status: "turned_off" })
      const result = await call(REVOKE, { id: "b1" })
      expect(service.revoke).toHaveBeenCalledWith({
        id: "b1",
        workspaceId: "ws-1",
      })
      expect(result).toMatchObject({ status: "turned_off" })
      expect(result).not.toHaveProperty("url")
    })

    test("a link with an unauthorized channel is not turned off", async () => {
      await expect(
        call(REVOKE, { id: "b1" }, fullContext(integrationsOnly)),
      ).rejects.toMatchObject({ code: "FORBIDDEN" })
      expect(service.revoke).not.toHaveBeenCalled()
    })
  })
})

describe("private API (connectLinkBundlesAPI)", () => {
  const view = (overrides: Record<string, unknown> = {}) =>
    bundleView({
      providers: ["messenger", "tiktok"],
      lastOpenedAt: null,
      ...overrides,
    })

  const context = (): PrivateContext => ({
    workspace: { id: "ws-1" },
    user: { id: "user-1" },
    resHeaders: new Headers(),
  })

  const call = (
    key: string,
    input: object,
    ctx: PrivateContext = context(),
  ) => {
    const procedure = privateRoutes.get(key)
    if (!procedure) {
      throw new Error(`No procedure for ${key}`)
    }
    return procedure.handler({ context: ctx, input })
  }

  const BASE = "/workspaces/{workspaceId}/connect-link-bundles"
  const LIST = `GET ${BASE}`
  const GET = `GET ${BASE}/{id}`
  const CREATE = `POST ${BASE}`
  const UPDATE = `PUT ${BASE}/{id}`
  const ROTATE = `POST ${BASE}/{id}/rotate`
  const REVOKE = `DELETE ${BASE}/{id}`

  beforeEach(() => {
    connectable.resolve.mockResolvedValue(["messenger", "instagram"])
    connectable.candidates.mockResolvedValue({
      connectable: ["messenger", "instagram"],
      notSetUp: ["tiktok"],
    })
    service.get.mockResolvedValue(view())
  })

  test("every procedure needs workspace membership and the super-admin permission", () => {
    expect([...gates.keys()].sort()).toEqual(
      [LIST, GET, CREATE, UPDATE, ROTATE, REVOKE].sort(),
    )
    for (const used of gates.values()) {
      expect(used).toEqual([
        { name: "workspace" },
        { name: "permission", key: "superAdmin" },
      ])
    }
  })

  describe("create", () => {
    beforeEach(() => {
      service.create.mockResolvedValue({
        view: view(),
        token: "cbx_clb_secret",
      })
    })

    test("starts with every connectable channel, records the signed-in user and returns the url once", async () => {
      const ctx = context()
      const result = await call(
        CREATE,
        { workspaceId: "ws-1", name: "Spring" },
        ctx,
      )

      expect(service.create).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        name: "Spring",
        providers: ["messenger", "instagram"],
        eligibleProviders: ["messenger", "instagram"],
        expiresInDays: null,
        issuerUserId: "user-1",
      })
      expect(result).toMatchObject({
        id: "b1",
        url: "https://app.test/connect-link/cbx_clb_secret",
        connectableProviders: ["messenger", "instagram"],
        notSetUpProviders: ["tiktok"],
      })
      expect(JSON.stringify(result)).not.toContain("issuer")
      expect(ctx.resHeaders.get("Cache-Control")).toBe("no-store")
    })

    test("a workspace with nothing connectable gets the typed error and no link", async () => {
      connectable.candidates.mockResolvedValue({
        connectable: [],
        notSetUp: ["tiktok"],
      })
      await expect(call(CREATE, { workspaceId: "ws-1" })).rejects.toMatchObject(
        {
          code: "connectLinkNoChannelAvailable",
        },
      )
      expect(service.create).not.toHaveBeenCalled()
    })
  })

  describe("get", () => {
    test("returns the url and the channels that can be ticked", async () => {
      service.revealToken.mockResolvedValue("cbx_clb_secret")
      const ctx = context()
      const result = await call(GET, { workspaceId: "ws-1", id: "b1" }, ctx)

      expect(service.get).toHaveBeenCalledWith({
        id: "b1",
        workspaceId: "ws-1",
      })
      expect(result).toMatchObject({
        url: "https://app.test/connect-link/cbx_clb_secret",
        connectableProviders: ["messenger", "instagram"],
        notSetUpProviders: ["tiktok"],
        unavailableProviders: ["tiktok"],
      })
      expect(ctx.resHeaders.get("Cache-Control")).toBe("no-store")
    })

    test("a link that is off or expired has no url", async () => {
      service.revealToken.mockResolvedValue(null)
      expect(await call(GET, { workspaceId: "ws-1", id: "b1" })).toMatchObject({
        url: null,
      })
    })
  })

  describe("list", () => {
    test("passes the cursor and returns no url", async () => {
      service.list.mockResolvedValue({ data: [view()], nextCursor: "c2" })
      const result = await call(LIST, {
        workspaceId: "ws-1",
        limit: 10,
        cursor: "c1",
      })

      expect(service.list).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        cursor: "c1",
        limit: 10,
      })
      expect(result).toMatchObject({ nextCursor: "c2" })
      expect(JSON.stringify(result)).not.toContain("url")
    })
  })

  describe("update, rotate and turn off", () => {
    test("update sends the revision the person saw and the channels the workspace offers now", async () => {
      service.update.mockResolvedValue(view())
      await call(UPDATE, {
        workspaceId: "ws-1",
        id: "b1",
        providers: ["messenger"],
        expectedRevision: 3,
      })
      expect(service.update).toHaveBeenCalledWith({
        id: "b1",
        workspaceId: "ws-1",
        expectedRevision: 3,
        name: undefined,
        providers: ["messenger"],
        eligibleProviders: ["messenger", "instagram"],
      })
    })

    test("a stale revision surfaces as the service's typed conflict", async () => {
      service.update.mockRejectedValue(
        Object.assign(new Error("stale"), { code: "connectLinkBundleStale" }),
      )
      await expect(
        call(UPDATE, {
          workspaceId: "ws-1",
          id: "b1",
          name: "x",
          expectedRevision: 1,
        }),
      ).rejects.toMatchObject({ code: "connectLinkBundleStale" })
    })

    test("rotate returns the new url once, no-store", async () => {
      service.rotate.mockResolvedValue({ view: view(), token: "cbx_clb_new" })
      const ctx = context()
      const result = await call(
        ROTATE,
        { workspaceId: "ws-1", id: "b1", expectedRevision: 3 },
        ctx,
      )
      expect(service.rotate).toHaveBeenCalledWith({
        id: "b1",
        workspaceId: "ws-1",
        expectedRevision: 3,
      })
      expect(result).toMatchObject({
        url: "https://app.test/connect-link/cbx_clb_new",
      })
      expect(ctx.resHeaders.get("Cache-Control")).toBe("no-store")
    })

    test.each([
      ["rotate", ROTATE, "rotate", { expectedRevision: 3 }],
      ["turn off", REVOKE, "revoke", {}],
    ])("%s reads what its response needs before it mutates: a failed lookup changes nothing", async (_name, key, method, extra) => {
      connectable.candidates.mockRejectedValue(new Error("redis down"))
      connectable.resolve.mockRejectedValue(new Error("redis down"))

      await expect(
        call(key, { workspaceId: "ws-1", id: "b1", ...extra }),
      ).rejects.toThrow("redis down")

      expect(service[method as "rotate" | "revoke"]).not.toHaveBeenCalled()
    })

    test("a failing owner or origin lookup stops create and rotate before anything changes", async () => {
      origin.resolve.mockRejectedValue(new Error("tenant lookup failed"))

      await expect(call(CREATE, { workspaceId: "ws-1" })).rejects.toThrow(
        "tenant lookup failed",
      )
      await expect(
        call(ROTATE, { workspaceId: "ws-1", id: "b1", expectedRevision: 3 }),
      ).rejects.toThrow("tenant lookup failed")
      expect(service.create).not.toHaveBeenCalled()
      expect(service.rotate).not.toHaveBeenCalled()
    })

    test("turn off revokes through the service", async () => {
      service.revoke.mockResolvedValue({ ...view(), status: "turned_off" })
      expect(
        await call(REVOKE, { workspaceId: "ws-1", id: "b1" }),
      ).toMatchObject({ status: "turned_off" })
      expect(service.revoke).toHaveBeenCalledWith({
        id: "b1",
        workspaceId: "ws-1",
      })
    })
  })
})
