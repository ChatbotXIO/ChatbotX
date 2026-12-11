import { beforeEach, describe, expect, test, vi } from "vitest"

const license = vi.hoisted(() => ({
  current: {
    state: "valid",
    limits: {} as Record<string, number | null>,
    limitPolicies: null as unknown,
  },
}))

vi.mock("../src/enterprise/license/service", () => ({
  getLicense: async () => license.current,
  isLicenseEntitled: (state: string) => state === "valid" || state === "grace",
}))
const instanceSettingRepository = vi.hoisted(() => ({
  getOrCreate: vi.fn(async (_key: string, value: string) => value),
}))
vi.mock("@chatbotx.io/database/repositories/instance-setting", () => ({
  instanceSettingRepository,
}))

const { getDeploymentLimit, getInstallationId } = await import(
  "../src/enterprise/license/deployment-pool"
)

const UUID_PATTERN = /^[0-9a-f-]{36}$/

beforeEach(() => {
  license.current = { state: "valid", limits: {}, limitPolicies: null }
  instanceSettingRepository.getOrCreate.mockClear()
})

describe("getDeploymentLimit", () => {
  test("resolves the signed limit with its policy", async () => {
    license.current.limits = { maxMonthlyActiveContacts: 100 }
    await expect(
      getDeploymentLimit("maxMonthlyActiveContacts"),
    ).resolves.toEqual({ limit: 100, hardCeiling: 110, warnAt: 80 })
  })

  test("an absent key is unlimited", async () => {
    await expect(getDeploymentLimit("maxWorkspaces")).resolves.toBeNull()
  })

  test.each([
    "expired",
    "missing",
    "invalid",
  ])("no limit when the license is %s", async (state) => {
    license.current = {
      state,
      limits: { maxWorkspaces: 1 },
      limitPolicies: null,
    }
    await expect(getDeploymentLimit("maxWorkspaces")).resolves.toBeNull()
  })
})

describe("getInstallationId", () => {
  test("creates the id once under a fixed key", async () => {
    const id = await getInstallationId()
    expect(instanceSettingRepository.getOrCreate).toHaveBeenCalledWith(
      "license.installationId",
      id,
    )
    expect(id).toMatch(UUID_PATTERN)
  })
})
