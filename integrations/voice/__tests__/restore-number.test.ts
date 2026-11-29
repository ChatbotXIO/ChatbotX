import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { beforeEach, describe, expect, it, vi } from "vitest"

const { decryptText, warn } = vi.hoisted(() => ({
  decryptText: vi.fn(async () => "token"),
  warn: vi.fn(),
}))
vi.mock("@chatbotx.io/encryption", () => ({
  encryptUtils: { decryptText },
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn, debug: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

import { integration } from "../src/integration"
import { restoreVoiceNumber } from "../src/twilio/restore"

const NUMBER_URL =
  "https://api.twilio.com/2010-04-01/Accounts/AC1/IncomingPhoneNumbers/PN1.json"

const auth = {
  authType: "custom" as const,
  provider: "twilio" as const,
  accountSid: "AC1",
  authTokenEncrypted: JSON.stringify({ ciphertext: "x" }),
}

const previousVoiceConfig = {
  voiceUrl: "https://old.example/voice",
  voiceMethod: "GET",
  statusCallback: "https://old.example/status",
  statusCallbackMethod: "POST",
  voiceApplicationSid: null,
}

const captureNumberUpdates = (status = 200) => {
  const bodies: URLSearchParams[] = []
  server.use(
    http.post(NUMBER_URL, async ({ request }) => {
      bodies.push(new URLSearchParams(await request.text()))
      return status === 200
        ? HttpResponse.json({})
        : HttpResponse.json({ message: "down" }, { status })
    }),
  )
  return bodies
}

beforeEach(() => {
  decryptText.mockClear()
  warn.mockClear()
})

describe("restoreVoiceNumber", () => {
  it("puts a Twilio number back on its previous config", async () => {
    const bodies = captureNumberUpdates()
    const result = await restoreVoiceNumber({
      auth,
      number: {
        provider: "twilio",
        providerNumberId: "PN1",
        previousVoiceConfig,
      },
    })
    expect(result).toBe("restored")
    expect(Object.fromEntries(bodies[0] ?? [])).toEqual({
      VoiceUrl: "https://old.example/voice",
      VoiceMethod: "GET",
      StatusCallback: "https://old.example/status",
      StatusCallbackMethod: "POST",
      VoiceApplicationSid: "",
    })
  })

  it("skips a number without a provider number id or another provider", async () => {
    const bodies = captureNumberUpdates()
    expect(
      await restoreVoiceNumber({
        auth,
        number: {
          provider: "twilio",
          providerNumberId: null,
          previousVoiceConfig,
        },
      }),
    ).toBe("skipped")
    expect(
      await restoreVoiceNumber({
        auth,
        number: {
          provider: "audiocodes",
          providerNumberId: "PN1",
          previousVoiceConfig,
        },
      }),
    ).toBe("skipped")
    expect(bodies).toHaveLength(0)
  })

  it("a Twilio failure is warn-logged and never thrown", async () => {
    captureNumberUpdates(500)
    const result = await restoreVoiceNumber({
      auth,
      number: {
        provider: "twilio",
        providerNumberId: "PN1",
        previousVoiceConfig: null,
      },
      log: { integrationId: "int-1" },
    })
    expect(result).toBe("failed")
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        err: expect.any(Error),
        integrationId: "int-1",
        numberSid: "PN1",
      }),
      expect.any(String),
    )
  })

  it("missing credentials are warn-logged and never thrown", async () => {
    const result = await restoreVoiceNumber({
      auth: { authType: "custom" },
      number: {
        provider: "twilio",
        providerNumberId: "PN1",
        previousVoiceConfig,
      },
    })
    expect(result).toBe("failed")
    expect(warn).toHaveBeenCalled()
  })
})

describe("voice integration disconnect (workspace teardown)", () => {
  it("restores the number carried on the teardown auth", async () => {
    const bodies = captureNumberUpdates()
    await integration.disconnect({
      ...auth,
      voiceNumber: {
        provider: "twilio",
        providerNumberId: "PN1",
        previousVoiceConfig,
      },
    } as never)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]?.get("VoiceUrl")).toBe("https://old.example/voice")
  })

  it("a restore failure resolves (teardown continues)", async () => {
    captureNumberUpdates(500)
    await expect(
      integration.disconnect({
        ...auth,
        voiceNumber: {
          provider: "twilio",
          providerNumberId: "PN1",
          previousVoiceConfig,
        },
      } as never),
    ).resolves.toBeUndefined()
  })

  it("plain auth without a number is a no-op", async () => {
    const bodies = captureNumberUpdates()
    await integration.disconnect(auth as never)
    expect(bodies).toHaveLength(0)
  })
})
