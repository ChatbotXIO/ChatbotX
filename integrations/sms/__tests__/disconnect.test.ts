import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, it, vi } from "vitest"

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { decryptText: vi.fn(async () => "token") },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn, debug: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

import { integration } from "../src/integration"

const POOL_URL = "https://messaging.twilio.com/v1/Services/MG1/PhoneNumbers/PN1"
// Exactly what workspace teardown's `inboxToAuth` builds for an sms inbox.
const teardownAuth = {
  authType: "custom" as const,
  provider: "twilio" as const,
  accountSid: "AC1",
  authTokenEncrypted: JSON.stringify({ ciphertext: "x" }),
  smsNumber: { messagingServiceSid: "MG1", providerNumberId: "PN1" },
}

describe("sms disconnect", () => {
  it("removes the number from the Messaging Service pool", async () => {
    const hit = vi.fn()
    server.use(
      http.delete(POOL_URL, () => {
        hit()
        return new HttpResponse(null, { status: 204 })
      }),
    )
    await integration.disconnect?.(teardownAuth as never)
    expect(hit).toHaveBeenCalledOnce()
  })

  it("never throws when Twilio fails", async () => {
    server.use(
      http.delete(POOL_URL, () => new HttpResponse(null, { status: 500 })),
    )
    await expect(
      integration.disconnect?.(teardownAuth as never),
    ).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalled()
  })

  it("does nothing without a number", async () => {
    const { smsNumber: _omit, ...plain } = teardownAuth
    await expect(
      integration.disconnect?.(plain as never),
    ).resolves.toBeUndefined()
  })
})
