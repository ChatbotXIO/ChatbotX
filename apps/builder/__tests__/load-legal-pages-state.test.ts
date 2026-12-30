// @vitest-environment node
import {
  legalPagesNotAvailableException,
  type TenantLegalPagesState,
} from "@chatbotx.io/business/tenant-legal-pages"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ service: { get: vi.fn() } }))
vi.mock("server-only", () => ({}))
vi.mock("@chatbotx.io/business/tenant-legal-pages", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/business/tenant-legal-pages")
  >()),
  tenantLegalPagesService: mocks.service,
}))

const { loadLegalPagesState } = await import(
  "../src/enterprise/features/legal-pages/lib/load-legal-pages-state"
)

beforeEach(() => {
  vi.clearAllMocks()
})

describe("loadLegalPagesState", () => {
  test("returns the state of the signed-in owner's tenant", async () => {
    const state = { published: false } as TenantLegalPagesState
    mocks.service.get.mockResolvedValue(state)

    expect(await loadLegalPagesState("owner-1")).toBe(state)
    expect(mocks.service.get).toHaveBeenCalledWith({
      scope: { kind: "owner", ownerId: "owner-1" },
    })
  })

  test("leaves the card out for an account without legal pages, so the Branding page still renders", async () => {
    mocks.service.get.mockRejectedValue(legalPagesNotAvailableException())

    expect(await loadLegalPagesState("owner-1")).toBeNull()
  })

  test("does not hide a real failure", async () => {
    const failure = new Error("db down")
    mocks.service.get.mockRejectedValue(failure)

    await expect(loadLegalPagesState("owner-1")).rejects.toBe(failure)
  })
})
