import { vi } from "vitest"

export const mockLicenseRepository = (
  token?: string,
  anchorLicenseId?: string,
) => {
  const findTokenByLicenseId = vi.fn().mockResolvedValue(token)
  const upsert = vi.fn()

  vi.doMock("@chatbotx.io/database/repositories/license", () => ({
    licenseRepository: { findTokenByLicenseId, upsert },
  }))
  // The activation anchor is an instance setting.
  vi.doMock("@chatbotx.io/database/repositories/instance-setting", () => ({
    instanceSettingRepository: {
      get: vi.fn().mockResolvedValue(anchorLicenseId),
      getOrCreate: vi.fn(
        async (_key: string, value: string) => anchorLicenseId ?? value,
      ),
    },
  }))
  // The token store runs under a Redis lock: run it in-process.
  vi.doMock("@chatbotx.io/redis", () => ({
    distributedLock: {
      runExclusive: ({ fn }: { fn: () => Promise<unknown> }) => fn(),
    },
  }))

  return { findTokenByLicenseId, upsert }
}
