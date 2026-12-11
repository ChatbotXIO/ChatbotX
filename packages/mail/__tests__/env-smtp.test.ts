import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

describe("isEnvSmtpConfigured", () => {
  beforeEach(() => {
    vi.stubEnv("SMTP_SERVER", "")
    vi.stubEnv("SMTP_FROM", "")
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  test("needs both SMTP_SERVER and SMTP_FROM", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const { isEnvSmtpConfigured } = await import("../src/index")
    vi.stubEnv("SMTP_SERVER", "smtp.example.com")
    expect(isEnvSmtpConfigured()).toBe(false)
    vi.stubEnv("SMTP_FROM", "ops@example.com")
    expect(isEnvSmtpConfigured()).toBe(true)
  })

  test("warns once when SMTP_FROM is missing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const { isEnvSmtpConfigured } = await import("../src/index")
    vi.stubEnv("SMTP_SERVER", "smtp.example.com")

    isEnvSmtpConfigured()
    isEnvSmtpConfigured()

    expect(warn).toHaveBeenCalledTimes(1)
  })
})
