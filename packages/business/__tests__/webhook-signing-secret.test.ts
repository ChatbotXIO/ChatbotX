// @vitest-environment node

import { createHmac } from "node:crypto"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  compareAndSetWebhookSigningSecret: vi.fn(),
  findWebhookWithSigningSecrets: vi.fn(),
  audit: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("../src/audit/dispatcher", () => ({
  dispatchAuditRecordSafely: mocks.audit,
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  compareAndSetWebhookSigningSecret: mocks.compareAndSetWebhookSigningSecret,
  findWebhookWithSigningSecrets: mocks.findWebhookWithSigningSecrets,
}))

// Reversible stand-in that still records the associated data it was given.
vi.mock("@chatbotx.io/encryption", async () => {
  const { z } = await import("zod")
  return {
    encryptedDataSchema: z.object({ text: z.string(), aad: z.string() }),
    encryptUtils: {
      encryptText: async (text: string, aad: string) => ({ text, aad }),
      decryptText: (blob: { text: string; aad: string }, aad: string) =>
        blob.aad === aad
          ? Promise.resolve(blob.text)
          : Promise.reject(new Error("aad mismatch")),
    },
  }
})

const { signWebhookBody, webhookSigningSecretService } = await import(
  "../src/webhook/signing-secret"
)
const { webhookSigningSecretAad } = await import(
  "@chatbotx.io/database/partials"
)

const OWNER = { workspaceId: "ws-1", webhookId: "w1" }
const NOW = new Date("2026-12-23T12:00:00.000Z")

const stored = (secret: string, owner = OWNER) =>
  JSON.stringify({
    text: secret,
    aad: webhookSigningSecretAad(owner.workspaceId, owner.webhookId),
  })

const webhookRow = (overrides: Record<string, unknown> = {}) => ({
  id: "w1",
  workspaceId: "ws-1",
  url: "https://example.test/hook",
  active: true,
  pausedUntil: null,
  disabledAt: null,
  signingSecret: null,
  previousSigningSecret: null,
  previousSecretExpiresAt: null,
  ...overrides,
})

describe("signWebhookBody", () => {
  const secret = `whsec_${Buffer.from("k".repeat(32)).toString("base64")}`
  const expected = (key: string, id: string, ts: number, body: string) =>
    `v1,${createHmac("sha256", Buffer.from(key.slice(6), "base64"))
      .update(`${id}.${ts}.${body}`)
      .digest("base64")}`

  test("signs {id}.{timestamp}.{body} with the decoded secret (Standard Webhooks)", async () => {
    const body = '{"a":"é"}'
    expect(
      await signWebhookBody({
        id: "d1",
        timestampSeconds: 1_700_000_000,
        body,
        secrets: [secret],
      }),
    ).toBe(expected(secret, "d1", 1_700_000_000, body))
  })

  test("matches the signature of the Standard Webhooks reference inputs", async () => {
    // Inputs of the official libraries' tests (go/java/csharp WebhookTest): secret, message id and payload.
    // The libraries compute the expected signature at run time, so the value was computed independently
    // with python hmac per the spec; the C# test's tampered fixture shares its first 38 characters.
    expect(
      await signWebhookBody({
        id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
        timestampSeconds: 1_614_265_330,
        body: '{"test": 2432232314}',
        secrets: ["whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"],
      }),
    ).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=")
  })

  test("signs with both secrets during a rotation grace window", async () => {
    const previous = `whsec_${Buffer.from("p".repeat(32)).toString("base64")}`
    const header = await signWebhookBody({
      id: "d1",
      timestampSeconds: 5,
      body: "x",
      secrets: [secret, previous],
    })
    expect(header.split(" ")).toEqual([
      expected(secret, "d1", 5, "x"),
      expected(previous, "d1", 5, "x"),
    ])
  })

  test("a changed body, id or timestamp changes the signature", async () => {
    const sign = (id: string, timestampSeconds: number, body: string) =>
      signWebhookBody({ id, timestampSeconds, body, secrets: [secret] })
    const base = await sign("d1", 1, "x")
    expect(await sign("d1", 1, "y")).not.toBe(base)
    expect(await sign("d2", 1, "x")).not.toBe(base)
    expect(await sign("d1", 2, "x")).not.toBe(base)
  })
})

describe("webhookSigningSecretService", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.compareAndSetWebhookSigningSecret.mockResolvedValue(true)
  })

  test("reveal returns the stored secret without writing", async () => {
    mocks.findWebhookWithSigningSecrets.mockResolvedValue(
      webhookRow({ signingSecret: stored("whsec_current") }),
    )

    expect(await webhookSigningSecretService.reveal(OWNER)).toBe(
      "whsec_current",
    )
    expect(mocks.compareAndSetWebhookSigningSecret).not.toHaveBeenCalled()
  })

  test("a webhook without a secret gets one, written only onto NULL", async () => {
    mocks.findWebhookWithSigningSecrets
      .mockResolvedValueOnce(webhookRow())
      .mockImplementationOnce(async () =>
        webhookRow({
          signingSecret:
            mocks.compareAndSetWebhookSigningSecret.mock.calls[0][0]
              .signingSecret,
        }),
      )

    const secret = await webhookSigningSecretService.reveal(OWNER)

    const write = mocks.compareAndSetWebhookSigningSecret.mock.calls[0][0]
    expect(write.expectedSigningSecret).toBeNull()
    expect(JSON.parse(write.signingSecret).aad).toBe(
      webhookSigningSecretAad("ws-1", "w1"),
    )
    expect(secret.startsWith("whsec_")).toBe(true)
  })

  test("reveal is audited as a view without the secret value", async () => {
    mocks.findWebhookWithSigningSecrets.mockResolvedValue(
      webhookRow({ signingSecret: stored("whsec_current") }),
    )

    await webhookSigningSecretService.reveal(OWNER)

    expect(mocks.audit).toHaveBeenCalledTimes(1)
    const [record] = mocks.audit.mock.calls[0]
    expect(record).toMatchObject({ action: "view" })
    expect(JSON.stringify(record)).not.toContain("whsec_current")
  })

  test("reveal of an unknown webhook is not found", async () => {
    mocks.findWebhookWithSigningSecrets.mockResolvedValue(null)
    await expect(webhookSigningSecretService.reveal(OWNER)).rejects.toThrow(
      "Webhook not found",
    )
  })

  test("a secret decrypts only under its own webhook (associated data)", async () => {
    mocks.findWebhookWithSigningSecrets.mockResolvedValue(
      webhookRow({
        signingSecret: stored("whsec_x", {
          workspaceId: "ws-1",
          webhookId: "other",
        }),
      }),
    )
    await expect(webhookSigningSecretService.reveal(OWNER)).rejects.toThrow(
      "aad mismatch",
    )
  })

  describe("rotate", () => {
    test("replaces the secret by compare-and-set and keeps the old one for 24 hours", async () => {
      mocks.findWebhookWithSigningSecrets.mockResolvedValue(
        webhookRow({ signingSecret: stored("whsec_old") }),
      )

      const secret = await webhookSigningSecretService.rotate(OWNER, NOW)

      const write = mocks.compareAndSetWebhookSigningSecret.mock.calls[0][0]
      expect(write.expectedSigningSecret).toBe(stored("whsec_old"))
      expect(write.previousSigningSecret).toBe(stored("whsec_old"))
      expect(write.previousSecretExpiresAt).toEqual(
        new Date("2026-12-24T12:00:00.000Z"),
      )
      expect(JSON.parse(write.signingSecret).text).toBe(secret)
      expect(secret).not.toBe("whsec_old")
      expect(mocks.audit).toHaveBeenCalledTimes(1)
      const [record] = mocks.audit.mock.calls[0]
      expect(record).toMatchObject({ action: "update" })
      expect(JSON.stringify(record)).not.toContain(secret)
    })

    test("a second rotation inside the grace window is refused before any write", async () => {
      mocks.findWebhookWithSigningSecrets.mockResolvedValue(
        webhookRow({
          signingSecret: stored("whsec_new"),
          previousSigningSecret: stored("whsec_old"),
          previousSecretExpiresAt: new Date("2026-12-23T18:00:00.000Z"),
        }),
      )

      await expect(
        webhookSigningSecretService.rotate(OWNER, NOW),
      ).rejects.toMatchObject({
        httpStatusCode: 409,
        code: "webhookSigningSecretGraceActive",
        rotatableAt: new Date("2026-12-23T18:00:00.000Z"),
      })
      expect(mocks.compareAndSetWebhookSigningSecret).not.toHaveBeenCalled()
    })

    test("a rotation after the grace window ended is allowed and passes `now` as the grace check", async () => {
      mocks.findWebhookWithSigningSecrets.mockResolvedValue(
        webhookRow({
          signingSecret: stored("whsec_new"),
          previousSigningSecret: stored("whsec_old"),
          previousSecretExpiresAt: new Date("2026-12-23T09:00:00.000Z"),
        }),
      )

      await webhookSigningSecretService.rotate(OWNER, NOW)

      expect(
        mocks.compareAndSetWebhookSigningSecret.mock.calls[0][0]
          .refuseGraceActiveAt,
      ).toBe(NOW)
    })

    test("a concurrent rotation that lost the compare-and-set is a conflict, not a silent overwrite", async () => {
      mocks.findWebhookWithSigningSecrets.mockResolvedValue(
        webhookRow({ signingSecret: stored("whsec_old") }),
      )
      mocks.compareAndSetWebhookSigningSecret.mockResolvedValue(false)

      await expect(
        webhookSigningSecretService.rotate(OWNER, NOW),
      ).rejects.toMatchObject({
        httpStatusCode: 409,
        code: "webhookSigningSecretConflict",
      })
      expect(mocks.audit).not.toHaveBeenCalled()
    })
  })

  describe("loadForDelivery", () => {
    test("returns null for a deleted webhook", async () => {
      mocks.findWebhookWithSigningSecrets.mockResolvedValue(null)
      expect(
        await webhookSigningSecretService.loadForDelivery(OWNER, NOW),
      ).toBeNull()
    })

    test("reads the webhook once when it already has a secret", async () => {
      mocks.findWebhookWithSigningSecrets.mockResolvedValue(
        webhookRow({ signingSecret: stored("whsec_current") }),
      )

      await webhookSigningSecretService.loadForDelivery(OWNER, NOW)

      expect(mocks.findWebhookWithSigningSecrets).toHaveBeenCalledTimes(1)
      expect(mocks.compareAndSetWebhookSigningSecret).not.toHaveBeenCalled()
    })

    test("a webhook deleted between the read and the first-secret write is null, not an error", async () => {
      mocks.findWebhookWithSigningSecrets
        .mockResolvedValueOnce(webhookRow())
        .mockResolvedValueOnce(null)

      expect(
        await webhookSigningSecretService.loadForDelivery(OWNER, NOW),
      ).toBeNull()
    })

    test("signs with the current secret alone outside a grace window", async () => {
      mocks.findWebhookWithSigningSecrets.mockResolvedValue(
        webhookRow({
          signingSecret: stored("whsec_current"),
          previousSigningSecret: stored("whsec_previous"),
          previousSecretExpiresAt: new Date("2026-12-23T11:59:59.000Z"),
        }),
      )

      const webhook = await webhookSigningSecretService.loadForDelivery(
        OWNER,
        NOW,
      )

      expect(webhook?.secrets).toEqual(["whsec_current"])
    })

    test("also signs with the previous secret during the grace window", async () => {
      mocks.findWebhookWithSigningSecrets.mockResolvedValue(
        webhookRow({
          signingSecret: stored("whsec_current"),
          previousSigningSecret: stored("whsec_previous"),
          previousSecretExpiresAt: new Date("2026-12-23T13:00:00.000Z"),
        }),
      )

      const webhook = await webhookSigningSecretService.loadForDelivery(
        OWNER,
        NOW,
      )

      expect(webhook?.secrets).toEqual(["whsec_current", "whsec_previous"])
      expect(webhook).toMatchObject({
        url: "https://example.test/hook",
        active: true,
        disabledAt: null,
      })
    })
  })
})
