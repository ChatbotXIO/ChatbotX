import type { EncryptedData } from "@chatbotx.io/encryption"
import { describe, expect, test, vi } from "vitest"
import { rotateWebhookSigningSecrets } from "../scripts/rotate-webhook-signing-secrets"
import { webhookSigningSecretAad } from "../src/partials/webhook"

const blob = (kid: string, text = kid): EncryptedData =>
  ({
    v: 1,
    kid,
    text,
    iv: "0".repeat(24),
    tag: "0".repeat(32),
  }) as unknown as EncryptedData

const stored = (kid: string, text = kid) => JSON.stringify(blob(kid, text))

type Row = {
  id: string
  previousSecretExpiresAt: Date | null
  previousSigningSecret: string | null
  signingSecret: string | null
  workspaceId: string
}

const row = (overrides: Partial<Row> & { id: string }): Row => ({
  workspaceId: "ws-1",
  signingSecret: stored("old"),
  previousSigningSecret: null,
  previousSecretExpiresAt: null,
  ...overrides,
})

const setup = (rows: Row[]) => {
  const crypto = {
    decrypt: vi.fn(async (value: EncryptedData) => `plain:${value.text}`),
    encrypt: vi.fn(
      async (secret: string) => blob("new", secret) as EncryptedData,
    ),
  }
  const repository = {
    compareAndSet: vi.fn(async () => true),
    listAfter: vi.fn(
      async ({ afterId, limit }: { afterId: string | null; limit: number }) =>
        rows.filter((r) => afterId === null || r.id > afterId).slice(0, limit),
    ),
  }
  return { crypto, repository }
}

describe("rotateWebhookSigningSecrets", () => {
  test("re-encrypts the current and the previous secret with the AAD of their webhook", async () => {
    const { crypto, repository } = setup([
      row({
        id: "1",
        previousSigningSecret: stored("old", "prev"),
        previousSecretExpiresAt: new Date("2026-12-24T00:00:00Z"),
      }),
    ])

    const result = await rotateWebhookSigningSecrets({
      activeKid: "new",
      crypto,
      dryRun: false,
      repository,
    })

    expect(result).toMatchObject({ rotated: 1, toRotate: 1, errors: 0 })
    expect(crypto.encrypt).toHaveBeenCalledWith(
      "plain:old",
      webhookSigningSecretAad("ws-1", "1"),
    )
    expect(repository.compareAndSet).toHaveBeenCalledWith({
      id: "1",
      workspaceId: "ws-1",
      expectedSigningSecret: stored("old"),
      signingSecret: stored("new", "plain:old"),
      previousSigningSecret: stored("new", "plain:prev"),
      previousSecretExpiresAt: new Date("2026-12-24T00:00:00Z"),
    })
  })

  test("skips secrets already under the active key and webhooks without a secret", async () => {
    const { crypto, repository } = setup([
      row({ id: "1", signingSecret: stored("new") }),
      row({ id: "2", signingSecret: null }),
    ])

    const result = await rotateWebhookSigningSecrets({
      activeKid: "new",
      crypto,
      dryRun: false,
      repository,
    })

    expect(result).toMatchObject({ scanned: 2, toRotate: 0, rotated: 0 })
    expect(repository.compareAndSet).not.toHaveBeenCalled()
  })

  test("a dry run counts but writes nothing", async () => {
    const { crypto, repository } = setup([row({ id: "1" })])

    const result = await rotateWebhookSigningSecrets({
      activeKid: "new",
      crypto,
      dryRun: true,
      repository,
    })

    expect(result.toRotate).toBe(1)
    expect(repository.compareAndSet).not.toHaveBeenCalled()
  })

  test("a secret rotated meanwhile is left alone and counted", async () => {
    const { crypto, repository } = setup([row({ id: "1" })])
    repository.compareAndSet.mockResolvedValue(false)

    const result = await rotateWebhookSigningSecrets({
      activeKid: "new",
      crypto,
      dryRun: false,
      repository,
    })

    expect(result).toMatchObject({ rotated: 0, skippedChanged: 1 })
  })

  test("one undecryptable row is counted as an error and the rest still rotate", async () => {
    const { crypto, repository } = setup([row({ id: "1" }), row({ id: "2" })])
    crypto.decrypt.mockRejectedValueOnce(new Error("no key"))
    vi.spyOn(console, "error").mockImplementation(() => undefined)

    const result = await rotateWebhookSigningSecrets({
      activeKid: "new",
      crypto,
      dryRun: false,
      repository,
    })

    expect(result).toMatchObject({ errors: 1, rotated: 1 })
  })

  test("pages through every webhook", async () => {
    const rows = Array.from({ length: 5 }, (_, index) =>
      row({ id: String(index + 1) }),
    )
    const { crypto, repository } = setup(rows)

    const result = await rotateWebhookSigningSecrets({
      activeKid: "new",
      batchSize: 2,
      crypto,
      dryRun: false,
      repository,
    })

    expect(result.scanned).toBe(5)
    expect(repository.listAfter).toHaveBeenCalledTimes(3)
  })
})
