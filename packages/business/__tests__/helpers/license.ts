import { vi } from "vitest"

export const mockLicenseRepository = (token?: string) => {
  const findTokenByLicenseId = vi.fn().mockResolvedValue(token)
  const upsert = vi.fn()

  vi.doMock("@chatbotx.io/database/repositories/license", () => ({
    licenseRepository: { findTokenByLicenseId, upsert },
  }))
  // The token store runs under a Redis lock: run it in-process.
  vi.doMock("@chatbotx.io/redis", () => ({
    distributedLock: {
      runExclusive: ({ fn }: { fn: () => Promise<unknown> }) => fn(),
    },
  }))

  return { findTokenByLicenseId, upsert }
}
