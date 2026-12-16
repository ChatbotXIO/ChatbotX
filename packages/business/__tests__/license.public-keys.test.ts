import { afterEach, describe, expect, it, vi } from "vitest"

const DEV_KID = "chatbotx-license-ed25519-dev"

const loadKids = async (nodeEnv: string) => {
  vi.stubEnv("NODE_ENV", nodeEnv)
  vi.resetModules()
  const { LICENSE_PUBLIC_KEYS } = await import(
    "../src/enterprise/license/public-keys"
  )
  return Object.keys(LICENSE_PUBLIC_KEYS)
}

describe("LICENSE_PUBLIC_KEYS", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("does not trust the dev key in a production build", async () => {
    const kids = await loadKids("production")

    expect(kids).not.toContain(DEV_KID)
    expect(kids).not.toHaveLength(0)
  })

  it("does not trust the dev key when NODE_ENV is unset", async () => {
    vi.stubEnv("NODE_ENV", "")
    vi.resetModules()
    const { LICENSE_PUBLIC_KEYS } = await import(
      "../src/enterprise/license/public-keys"
    )

    expect(Object.keys(LICENSE_PUBLIC_KEYS)).not.toContain(DEV_KID)
  })

  it("trusts the dev key in development and tests", async () => {
    await expect(loadKids("development")).resolves.toContain(DEV_KID)
  })
})
