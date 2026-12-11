import { beforeEach, describe, expect, test, vi } from "vitest"

const instanceSettingRepository = vi.hoisted(() => ({
  get: vi.fn(async (_key: string): Promise<string | undefined> => undefined),
  getOrCreate: vi.fn(async (_key: string, value: string) => value),
}))
vi.mock("@chatbotx.io/database/repositories/instance-setting", () => ({
  instanceSettingRepository,
}))

const { getInstallationId } = await import(
  "../src/enterprise/license/deployment-pool"
)

const UUID_PATTERN = /^[0-9a-f-]{36}$/

beforeEach(() => {
  instanceSettingRepository.get.mockReset()
  instanceSettingRepository.get.mockResolvedValue(undefined)
  instanceSettingRepository.getOrCreate.mockClear()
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

  test("reads an existing id without inserting", async () => {
    instanceSettingRepository.get.mockResolvedValue("existing-id")

    await expect(getInstallationId()).resolves.toBe("existing-id")
    expect(instanceSettingRepository.get).toHaveBeenCalledWith(
      "license.installationId",
    )
    expect(instanceSettingRepository.getOrCreate).not.toHaveBeenCalled()
  })
})
