// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const { list, warn } = vi.hoisted(() => ({ list: vi.fn(), warn: vi.fn() }))

vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/database/repositories")
  >()),
  userRepository: { listWhitelabelAccountsByEmail: list },
}))
vi.mock("../src/logger", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn },
}))

const { tenantService } = await import("../src/enterprise/tenant/service")
const { userService } = await import("../src/user/service")

const account = (id: number) => ({
  userId: `u${id}`,
  emailVerified: true,
  tenantId: String(id),
  domain: `t${id}.test`,
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe("userService.listWhitelabelAccountsByEmail", () => {
  test("normalizes the email and returns up to ten accounts without a warning", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => account(i))
    list.mockResolvedValue(rows)

    const accounts = await userService.listWhitelabelAccountsByEmail(" A@B.co ")

    expect(list).toHaveBeenCalledWith({ email: "a@b.co", limit: 11 })
    expect(accounts).toEqual(rows)
    expect(warn).not.toHaveBeenCalled()
  })

  test("caps the list at ten and logs it without the email", async () => {
    list.mockResolvedValue(Array.from({ length: 11 }, (_, i) => account(i)))

    const accounts = await userService.listWhitelabelAccountsByEmail("a@b.co")

    expect(accounts).toHaveLength(10)
    expect(warn).toHaveBeenCalledOnce()
    expect(JSON.stringify(warn.mock.calls)).not.toContain("a@b.co")
  })
})

describe("tenantService.findOwnBranding", () => {
  const brandingOf = (tenant: Record<string, unknown>) => {
    vi.spyOn(tenantService, "findById").mockResolvedValue(tenant as never)
    return tenantService.findOwnBranding({
      tenantId: "42",
      domain: "app.reseller.test",
    })
  }

  test("returns what the reseller set", async () => {
    await expect(
      brandingOf({
        brandName: "Reseller",
        logoLightPath: "logos/light.png",
        logoDarkPath: "logos/dark.png",
        storageUrl: "https://cdn.reseller.test/files/",
        policyUrl: "https://reseller.test/privacy",
        termsOfServiceUrl: "https://reseller.test/terms",
      }),
    ).resolves.toEqual({
      name: "Reseller",
      logoLightUrl: "https://cdn.reseller.test/files/logos/light.png",
      logoDarkUrl: "https://cdn.reseller.test/files/logos/dark.png",
      policyUrl: "https://reseller.test/privacy",
      termsOfServiceUrl: "https://reseller.test/terms",
    })
  })

  test("serves logos from the platform storage when the reseller has none", async () => {
    vi.stubEnv("NEXT_PUBLIC_STORAGE_URL", "https://cdn.example.com/files")

    const branding = await brandingOf({
      logoLightPath: "logos/light.png",
      storageUrl: null,
    })
    vi.unstubAllEnvs()

    expect(branding.logoLightUrl).toBe(
      "https://cdn.example.com/files/logos/light.png",
    )
  })

  test("never falls back to the platform's name, logos or links", async () => {
    await expect(
      brandingOf({
        brandName: null,
        logoLightPath: null,
        logoDarkPath: null,
        storageUrl: null,
        policyUrl: null,
        termsOfServiceUrl: null,
      }),
    ).resolves.toEqual({
      name: "app.reseller.test",
      logoLightUrl: null,
      logoDarkUrl: null,
      policyUrl: null,
      termsOfServiceUrl: null,
    })
  })
})
