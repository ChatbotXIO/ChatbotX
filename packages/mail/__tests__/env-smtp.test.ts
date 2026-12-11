import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { getEnvSmtpIssue, isEnvSmtpConfigured } from "../src/index"

describe("env SMTP configuration", () => {
  beforeEach(() => {
    vi.stubEnv("SMTP_SERVER", "")
    vi.stubEnv("SMTP_FROM", "")
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test("needs both SMTP_SERVER and SMTP_FROM", () => {
    expect(getEnvSmtpIssue()).toBe("missing_server")
    vi.stubEnv("SMTP_SERVER", "smtp.example.com")
    expect(isEnvSmtpConfigured()).toBe(false)
    expect(getEnvSmtpIssue()).toBe("missing_from")
    vi.stubEnv("SMTP_FROM", "ops@example.com")
    expect(isEnvSmtpConfigured()).toBe(true)
    expect(getEnvSmtpIssue()).toBeNull()
  })

  test("never writes to the console", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    vi.stubEnv("SMTP_SERVER", "smtp.example.com")
    getEnvSmtpIssue()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})
