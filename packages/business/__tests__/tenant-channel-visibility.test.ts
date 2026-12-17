import { ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"

// ---------------------------------------------------------------------------
// tenantService.resolveVisibleChannels is the two-tier channel-visibility
// policy: the platform (root tenant) sets the ceiling for every tenant, and a
// reseller's own tenant can only narrow it further — never widen it. A
// suspended reseller tenant's hiddenChannels must be ignored entirely (they
// lose their own policy, not gain access back). This is a pure UI-visibility
// gate: it must never be consulted for anything beyond deciding what to
// offer on the create picker.
// ---------------------------------------------------------------------------

vi.mock("@chatbotx.io/database/client", () => ({
  db: { query: { tenantModel: { findFirst: vi.fn() } } },
  eq: vi.fn((a: unknown, b: unknown) => ({ eq: [a, b] })),
}))

vi.mock("@chatbotx.io/database/schema", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  tenantModel: { ownerId: "tenant.ownerId" },
}))

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withCache: (_key: string, fn: () => unknown) => fn(),
  invalidateCacheByTags: vi.fn(async () => undefined),
}))

const { tenantService } = await import("../src/enterprise/tenant/service")

type TenantRow = {
  status: string
  hiddenChannels?: string[] | null
  hiddenFeatures?: string[] | null
}

describe("tenantService.resolveVisibleChannels", () => {
  let root: TenantRow | null
  let own: TenantRow | null

  beforeEach(() => {
    root = null
    own = null
    vi.spyOn(tenantService, "findById").mockImplementation(
      (tenantId) =>
        Promise.resolve(tenantId === ROOT_TENANT_ID ? root : own) as ReturnType<
          typeof tenantService.findById
        >,
    )
  })

  test("hides nothing when neither tier has configured anything (opt-out default)", async () => {
    const visible = await tenantService.resolveVisibleChannels({
      tenantId: "tenant-1",
    })

    expect(visible).toContain("whatsapp")
    expect(visible).toContain("zalo")
    expect(visible).not.toContain("smtp")
    expect(visible).not.toContain("omnichannel")
  })

  test("platform hiding a channel removes it for every tenant, including the root tenant", async () => {
    root = { status: "active", hiddenChannels: ["tiktok"] }
    own = null

    const visible = await tenantService.resolveVisibleChannels({
      tenantId: ROOT_TENANT_ID,
    })

    expect(visible).not.toContain("tiktok")
    expect(visible).toContain("whatsapp")
  })

  test("a reseller can narrow further on top of the platform ceiling", async () => {
    root = { status: "active", hiddenChannels: ["tiktok"] }
    own = { status: "active", hiddenChannels: ["zalo"] }

    const visible = await tenantService.resolveVisibleChannels({
      tenantId: "tenant-1",
    })

    expect(visible).not.toContain("tiktok")
    expect(visible).not.toContain("zalo")
    expect(visible).toContain("whatsapp")
  })

  test("a reseller cannot un-hide a channel the platform already hid", async () => {
    root = { status: "active", hiddenChannels: ["tiktok"] }
    // Reseller's own hiddenChannels does not include tiktok — irrelevant, it
    // was never theirs to allow back in.
    own = { status: "active", hiddenChannels: [] }

    const visible = await tenantService.resolveVisibleChannels({
      tenantId: "tenant-1",
    })

    expect(visible).not.toContain("tiktok")
  })

  test("ignores a suspended reseller tenant's hiddenChannels entirely", async () => {
    root = { status: "active", hiddenChannels: [] }
    own = { status: "suspended", hiddenChannels: ["zalo"] }

    const visible = await tenantService.resolveVisibleChannels({
      tenantId: "tenant-1",
    })

    expect(visible).toContain("zalo")
  })

  test("a root-tenant workspace ignores the reseller tier, even when a reseller owns it", async () => {
    own = { status: "active", hiddenChannels: ["whatsapp"] }

    const visible = await tenantService.resolveVisibleChannels({
      tenantId: ROOT_TENANT_ID,
    })

    expect(visible).toContain("whatsapp")
  })
})

describe("tenantService.resolveHiddenFeatures", () => {
  let root: TenantRow | null
  let own: TenantRow | null

  beforeEach(() => {
    root = null
    own = null
    vi.spyOn(tenantService, "findById").mockImplementation(
      (tenantId) =>
        Promise.resolve(tenantId === ROOT_TENANT_ID ? root : own) as ReturnType<
          typeof tenantService.findById
        >,
    )
  })

  test("hides nothing when no tenant row or null columns exist (backward compatible)", async () => {
    expect([
      ...(await tenantService.resolveHiddenFeatures({ tenantId: "tenant-1" })),
    ]).toEqual([])

    root = { status: "active", hiddenFeatures: null }
    own = { status: "active", hiddenFeatures: null }
    expect([
      ...(await tenantService.resolveHiddenFeatures({ tenantId: "tenant-1" })),
    ]).toEqual([])
  })

  test("unions the platform ceiling with the workspace's active tenant", async () => {
    root = { status: "active", hiddenFeatures: ["ads.google"] }
    own = { status: "active", hiddenFeatures: ["ads.meta"] }

    const hidden = await tenantService.resolveHiddenFeatures({
      tenantId: "tenant-1",
    })

    expect([...hidden].sort()).toEqual(["ads.google", "ads.meta"])
  })

  test("a root-tenant workspace gets the platform set only", async () => {
    root = { status: "active", hiddenFeatures: ["ads"] }
    own = { status: "active", hiddenFeatures: ["ads.meta"] }

    const hidden = await tenantService.resolveHiddenFeatures({
      tenantId: ROOT_TENANT_ID,
    })

    expect([...hidden]).toEqual(["ads"])
  })

  test("ignores a suspended reseller tenant's hiddenFeatures", async () => {
    own = { status: "suspended", hiddenFeatures: ["ads"] }

    expect([
      ...(await tenantService.resolveHiddenFeatures({ tenantId: "tenant-1" })),
    ]).toEqual([])
  })
})
