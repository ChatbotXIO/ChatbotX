import { vi } from "vitest"

export const mockLicenseRepository = (token?: string) => {
  const findTokenByLicenseId = vi.fn().mockResolvedValue(token)
  const upsert = vi.fn()

  vi.doMock("@chatbotx.io/database/repositories/license", () => ({
    licenseRepository: { findTokenByLicenseId, upsert },
  }))

  return { findTokenByLicenseId, upsert }
}
