// @vitest-environment node

import type { WebhookEchoDetector } from "@chatbotx.io/sdk"
import { NextRequest } from "next/server"
import { afterAll, describe, expect, test, vi } from "vitest"

const loggerInfo = vi.fn()
const loggerDebug = vi.fn()

vi.mock("@/lib/log", () => ({
  logger: {
    debug: loggerDebug,
    error: vi.fn(),
    info: loggerInfo,
    // The real production logger is a pino child, so `isLevelEnabled` exists at
    // runtime. Without it here the diagnostic path would throw and be swallowed
    // by `logWebhookRequestBody`'s catch, hiding a broken call site.
    isLevelEnabled: vi.fn(() => true),
  },
}))

// Pin LOG_DEBUG before loading the module: `@chatbotx.io/logger` resolves its
// diagnostic level once at import time, so a shell-exported LOG_DEBUG=true would
// otherwise make `logDiagnostic` emit at info and flip this suite's assertions.
vi.stubEnv("LOG_DEBUG", "")
// Also read once at import time: echoes of "listed" are logged, others are not.
vi.stubEnv("WEBHOOK_ECHO_LOG_CHANNELS", " listed ,")

const { logWebhookRequestBody, sanitizeWebhookBody } = await import(
  "../src/lib/webhook-log"
)

afterAll(() => {
  vi.unstubAllEnvs()
})

// Redaction and capping themselves are covered generically in
// `packages/logger/__tests__/redact.test.ts`. These tests cover only the
// webhook-specific glue: parsing a raw body string and the fail-closed
// omission of anything that cannot be safely redacted.
describe("sanitizeWebhookBody", () => {
  test("redacts secrets end-to-end for a parseable JSON body", () => {
    const body = JSON.stringify({
      access_token: "abc123",
      user: { token: "nested-secret", name: "alice" },
    })

    const result = JSON.parse(sanitizeWebhookBody(body))

    expect(result.access_token).toBe("[redacted]")
    expect(result.user.token).toBe("[redacted]")
    expect(result.user.name).toBe("alice")
  })

  test("redacts the SDP value nested in a WhatsApp calling session (the `sdp` key, not the whole session)", () => {
    const sentinel = "v=0 SENTINEL-SDP-OFFER-DO-NOT-LOG"
    const body = JSON.stringify({
      entry: [
        {
          changes: [
            {
              field: "calls",
              value: {
                calls: [
                  {
                    id: "wacid.ABC",
                    event: "connect",
                    session: { sdp_type: "offer", sdp: sentinel },
                  },
                ],
              },
            },
          ],
        },
      ],
    })

    const result = sanitizeWebhookBody(body)

    // Only the `sdp` value is redacted — the `session` wrapper is kept (adding
    // `session` to the global key set was too broad a blast radius; the SDP is
    // the secret). See `packages/logger/src/redact.ts`.
    expect(result).not.toContain(sentinel)
    expect(result).toContain('"sdp":"[redacted]"')
    expect(result).toContain('"sdp_type":"offer"')
  })

  test("omits a non-JSON body instead of logging it raw", () => {
    const body = "access_token=super-secret&foo=bar"

    const result = sanitizeWebhookBody(body)

    expect(result).not.toContain("super-secret")
    expect(result).toContain("[body omitted for safety")
  })

  test("omits an oversized body instead of parsing or logging it raw", () => {
    const hugeValue = "a".repeat(70_000)
    const body = JSON.stringify({ access_token: hugeValue })

    const result = sanitizeWebhookBody(body)

    // Parsing is skipped AND the raw body is not emitted — no secret leak.
    expect(result).not.toContain(hugeValue)
    expect(result).toContain("[body omitted for safety: too large to redact")
  })

  test("redacts a body exactly at the parse limit but omits one char over it", () => {
    // For an all-"a" value the JSON is `{"v":"<value>"}` = value.length + 8.
    const wrapperLength = `{"v":""}`.length

    const atLimitBody = JSON.stringify({
      v: "a".repeat(65_536 - wrapperLength),
    })
    expect(atLimitBody.length).toBe(65_536)
    expect(sanitizeWebhookBody(atLimitBody)).not.toContain("[body omitted")

    const overLimitBody = JSON.stringify({
      v: "a".repeat(65_537 - wrapperLength),
    })
    expect(overLimitBody.length).toBe(65_537)
    expect(sanitizeWebhookBody(overLimitBody)).toContain(
      "[body omitted for safety: too large to redact",
    )
  })

  test("leaves a small parseable body intact", () => {
    const body = JSON.stringify({ ok: true })

    expect(sanitizeWebhookBody(body)).toBe(JSON.stringify({ ok: true }))
  })
})

describe("logWebhookRequestBody", () => {
  test("never throws when reading the cloned request body rejects", async () => {
    loggerInfo.mockClear()
    const req = {
      clone: () => ({
        text: () => Promise.reject(new Error("stream errored")),
      }),
    } as unknown as Parameters<typeof logWebhookRequestBody>[1]

    await expect(
      logWebhookRequestBody("telegram", req),
    ).resolves.toBeUndefined()

    expect(loggerInfo).toHaveBeenCalledWith(
      expect.objectContaining({ integrationType: "telegram" }),
      "Failed to read webhook request body for logging",
    )
  })

  test("never emits a WhatsApp calling SDP offer through the diagnostic payload", async () => {
    loggerInfo.mockClear()
    loggerDebug.mockClear()
    const sentinel = "v=0 SENTINEL-SDP-OFFER-DO-NOT-LOG"
    const rawBody = JSON.stringify({
      entry: [
        {
          changes: [
            {
              field: "calls",
              value: {
                calls: [
                  {
                    id: "wacid.ABC",
                    event: "connect",
                    session: { sdp_type: "offer", sdp: sentinel },
                  },
                ],
              },
            },
          ],
        },
      ],
    })
    const req = {
      clone: () => ({ text: () => Promise.resolve(rawBody) }),
    } as unknown as Parameters<typeof logWebhookRequestBody>[1]

    await logWebhookRequestBody("whatsapp", req)

    expect(loggerDebug).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.not.stringContaining(sentinel),
      }),
      "Webhook request body payload",
    )
  })

  test("logs the metadata line and the sanitized diagnostic payload", async () => {
    loggerInfo.mockClear()
    loggerDebug.mockClear()
    const rawBody = JSON.stringify({ ok: true, token: "secret" })
    const req = {
      clone: () => ({ text: () => Promise.resolve(rawBody) }),
    } as unknown as Parameters<typeof logWebhookRequestBody>[1]

    await logWebhookRequestBody("messenger", req)

    // Metadata line only — original, uncapped content length; no failure line.
    expect(loggerInfo).toHaveBeenCalledTimes(1)
    expect(loggerInfo).toHaveBeenCalledWith(
      { integrationType: "messenger", contentLength: rawBody.length },
      "Webhook request body",
    )
    // Diagnostic payload actually emitted, with the body sanitized (redacted).
    expect(loggerDebug).toHaveBeenCalledWith(
      { integrationType: "messenger", body: sanitizeWebhookBody(rawBody) },
      "Webhook request body payload",
    )
  })
})

describe("logWebhookRequestBody echo skipping", () => {
  const isEchoOnly = vi.fn(
    (payload: unknown) =>
      typeof payload === "object" && payload !== null && "echo" in payload,
  )
  const echo: WebhookEchoDetector = { markers: ["echo"], isEchoOnly }
  const request = (rawBody: string) =>
    new NextRequest("http://localhost/integrations/channel/webhook", {
      method: "POST",
      body: rawBody,
    })
  const reset = () => {
    loggerInfo.mockClear()
    loggerDebug.mockClear()
    isEchoOnly.mockClear()
  }

  test("logs nothing for an echo-only webhook and leaves the body readable", async () => {
    reset()
    const rawBody = JSON.stringify({ echo: true })
    const req = request(rawBody)

    await logWebhookRequestBody("channel", req, echo)

    expect(loggerInfo).not.toHaveBeenCalled()
    expect(loggerDebug).not.toHaveBeenCalled()
    expect(await req.text()).toBe(rawBody)
  })

  test("logs a webhook the channel does not call echo-only", async () => {
    reset()
    const rawBody = JSON.stringify({ text: "echo in a customer message" })

    await logWebhookRequestBody("channel", request(rawBody), echo)

    expect(isEchoOnly).toHaveBeenCalledTimes(1)
    expect(loggerInfo).toHaveBeenCalledWith(
      { integrationType: "channel", contentLength: rawBody.length },
      "Webhook request body",
    )
  })

  test("never parses a body without any of the channel's markers", async () => {
    reset()

    await logWebhookRequestBody("channel", request('{"text":"hi"}'), echo)

    expect(isEchoOnly).not.toHaveBeenCalled()
    expect(loggerInfo).toHaveBeenCalledTimes(1)
  })

  test("logs an echo of a channel listed in WEBHOOK_ECHO_LOG_CHANNELS", async () => {
    reset()

    await logWebhookRequestBody("listed", request('{"echo":true}'), echo)

    expect(isEchoOnly).not.toHaveBeenCalled()
    expect(loggerInfo).toHaveBeenCalledTimes(1)
  })

  test("keeps logging an echo body above the parse limit", async () => {
    reset()
    const rawBody = JSON.stringify({ echo: "a".repeat(70_000) })

    await logWebhookRequestBody("channel", request(rawBody), echo)

    expect(isEchoOnly).not.toHaveBeenCalled()
    expect(loggerInfo).toHaveBeenCalledTimes(1)
  })
})
