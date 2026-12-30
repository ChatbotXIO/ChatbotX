import { ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import { tenantRepository } from "@chatbotx.io/database/repositories"
import { beforeEach, describe, expect, test, vi } from "vitest"

type TenantRow = {
  id: string
  status: string
  leadConnectorName: string | null
}

const state = vi.hoisted(() => ({
  findFirst: vi.fn(),
  cache: new Map<string, { value: unknown; tags: string[] }>(),
}))

vi.mock("@chatbotx.io/database/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: { query: { tenantModel: { findFirst: state.findFirst } } },
}))

// A real (tag-invalidated) cache, so a rename has to bust it to be seen.
vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withCache: async (
    key: string,
    fn: () => Promise<unknown>,
    options: { tags: string[] },
  ) => {
    const hit = state.cache.get(key)
    if (hit) {
      return hit.value
    }
    const value = await fn()
    state.cache.set(key, { value, tags: options.tags })
    return value
  },
  invalidateCacheByTags: (tags: string[]) => {
    for (const [key, entry] of state.cache) {
      if (entry.tags.some((tag) => tags.includes(tag))) {
        state.cache.delete(key)
      }
    }
    return Promise.resolve()
  },
}))

const { tenantService } = await import("../src/enterprise/tenant/service")

let row: TenantRow | undefined

beforeEach(() => {
  vi.restoreAllMocks()
  state.cache.clear()
  row = { id: "tenant-1", status: "active", leadConnectorName: "Acme CRM" }
  state.findFirst.mockReset()
  state.findFirst.mockImplementation(() => Promise.resolve(row && { ...row }))
})

const resolve = (tenantId = "tenant-1") =>
  tenantService.resolveLeadConnectorName({ tenantId })

describe("tenantService.resolveLeadConnectorName", () => {
  test("returns the name of an active tenant", async () => {
    await expect(resolve()).resolves.toBe("Acme CRM")
  })

  test("the root tenant always uses the default", async () => {
    await expect(resolve(ROOT_TENANT_ID)).resolves.toBe("LeadConnector")
  })

  test.each([
    ["suspended", { status: "suspended", leadConnectorName: "Acme CRM" }],
    ["null", { status: "active", leadConnectorName: null }],
    ["blank", { status: "active", leadConnectorName: "   " }],
  ])("a %s name or tenant gives the default", async (_label, patch) => {
    row = { id: "tenant-1", ...patch }

    await expect(resolve()).resolves.toBe("LeadConnector")
  })

  test("a missing tenant gives the default", async () => {
    row = undefined

    await expect(resolve()).resolves.toBe("LeadConnector")
  })

  test("a rename shows up without waiting for the cache to expire", async () => {
    await expect(resolve()).resolves.toBe("Acme CRM")
    vi.spyOn(tenantRepository, "updateByOwner").mockImplementation(
      (_ownerId, data) => {
        row = { ...(row as TenantRow), ...(data as Partial<TenantRow>) }
        return Promise.resolve("tenant-1")
      },
    )

    await tenantService.upsertByOwner("reseller-1", {
      leadConnectorName: "Beta CRM",
    })

    await expect(resolve()).resolves.toBe("Beta CRM")
  })
})
