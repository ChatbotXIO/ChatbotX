import type { EncryptedData } from "@chatbotx.io/encryption"
import { describe, expect, test, vi } from "vitest"
import { runEncryptionKeyRotation } from "../scripts/rotate-encryption-key-coordinator"
import { rotatePlatformAiCredentials } from "../scripts/rotate-platform-ai-credentials"
import {
  type PlatformCredentialRotationRow,
  rotatePlatformCredentials,
} from "../scripts/rotate-platform-credentials"
import type { AiPlatformCredentialProvider } from "../src/partials/platform-ai-credential"

const blob = (kid: string, label = kid) =>
  ({ v: 1, kid, iv: "0", text: label, tag: "0" }) as unknown as EncryptedData

type AiRow = {
  id: string
  userId: string | null
  kind: "agent" | "router"
  provider: AiPlatformCredentialProvider
  secret: EncryptedData
}

const aiRepository = (rows: AiRow[], swapResult: (id: string) => boolean) => ({
  listPageForRotation: vi.fn(
    async ({ afterId, limit }: { afterId: string | null; limit: number }) =>
      rows
        .filter((row) => afterId === null || row.id > afterId)
        .slice(0, limit),
  ),
  swapSecret: vi.fn(async ({ id }: { id: string }) => swapResult(id)),
})

const aiCrypto = () => ({
  decrypt: vi.fn(async (value: EncryptedData) => ({
    apiKey: `key-of-${value.text}`,
  })),
  encrypt: vi.fn(async (secret: { apiKey: string }) =>
    blob("new", secret.apiKey),
  ),
})

describe("rotatePlatformAiCredentials", () => {
  test("re-encrypts only { apiKey } with the row's own AAD", async () => {
    const repo = aiRepository(
      [
        {
          id: "1",
          userId: null,
          kind: "agent",
          provider: "openai",
          secret: blob("old", "a"),
        },
        {
          id: "2",
          userId: "7",
          kind: "router",
          provider: "typesafe",
          secret: blob("old", "b"),
        },
        {
          id: "3",
          userId: null,
          kind: "agent",
          provider: "gemini",
          secret: blob("new", "c"),
        },
      ],
      () => true,
    )
    const crypto = aiCrypto()

    const result = await rotatePlatformAiCredentials({
      activeKid: "new",
      batchSize: 2,
      crypto,
      dryRun: false,
      repository: repo,
    })

    expect(result).toEqual({
      errors: 0,
      rotated: 2,
      scanned: 3,
      skippedChanged: 0,
      toRotate: 2,
    })
    expect(crypto.decrypt).toHaveBeenCalledWith(
      blob("old", "a"),
      "platform-ai:agent:openai",
    )
    expect(crypto.decrypt).toHaveBeenCalledWith(
      blob("old", "b"),
      "user-ai:7:router:typesafe",
    )
    expect(crypto.encrypt).toHaveBeenCalledWith(
      { apiKey: "key-of-a" },
      "platform-ai:agent:openai",
    )
    expect(repo.swapSecret).toHaveBeenCalledWith({
      id: "1",
      previousSecret: blob("old", "a"),
      nextSecret: blob("new", "key-of-a"),
    })
  })

  test("a concurrent admin save is skippedChanged, not rotated", async () => {
    const repo = aiRepository(
      [
        {
          id: "1",
          userId: null,
          kind: "agent",
          provider: "muse",
          secret: blob("old"),
        },
      ],
      () => false,
    )
    const result = await rotatePlatformAiCredentials({
      activeKid: "new",
      crypto: aiCrypto(),
      dryRun: false,
      repository: repo,
    })
    expect(result).toMatchObject({ rotated: 0, skippedChanged: 1, errors: 0 })
  })

  test("dry run counts without writing", async () => {
    const repo = aiRepository(
      [
        {
          id: "1",
          userId: null,
          kind: "agent",
          provider: "claude",
          secret: blob("old"),
        },
      ],
      () => true,
    )
    const result = await rotatePlatformAiCredentials({
      activeKid: "new",
      crypto: aiCrypto(),
      dryRun: true,
      repository: repo,
    })
    expect(result.toRotate).toBe(1)
    expect(repo.swapSecret).not.toHaveBeenCalled()
  })
})

describe("runEncryptionKeyRotation", () => {
  const ok = {
    errors: 0,
    rotated: 1,
    scanned: 1,
    skippedChanged: 0,
    toRotate: 1,
  }

  test("runs PlatformCredential and PlatformAiCredential together", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined)
    const channelRows: PlatformCredentialRotationRow[] = [
      { id: "10", type: "giphy", userId: null, value: blob("old") },
    ]
    const replaceValue = vi.fn(async () => undefined)
    const report = await runEncryptionKeyRotation({
      platformCredentials: () =>
        rotatePlatformCredentials({
          activeKid: "new",
          dryRun: false,
          crypto: {
            decrypt: async <T>() => ({ apiKey: "giphy" }) as T,
            encrypt: async () => blob("new"),
          },
          repository: {
            listAll: async () => channelRows,
            replaceValue,
          },
        }),
      platformAiCredentials: () =>
        rotatePlatformAiCredentials({
          activeKid: "new",
          crypto: aiCrypto(),
          dryRun: false,
          repository: aiRepository(
            [
              {
                id: "1",
                userId: null,
                kind: "agent",
                provider: "openai",
                secret: blob("old"),
              },
            ],
            () => true,
          ),
        }),
      connectionAuthorizations: async () => ok,
      socialAccountTokens: async () => ok,
    })

    expect(report.failed).toBe(false)
    expect(report.results.platformCredentials?.rotated).toBe(1)
    expect(report.results.platformAiCredentials?.rotated).toBe(1)
    expect(replaceValue).toHaveBeenCalledTimes(1)
  })

  test("a failing group keeps the overall status failed but runs the rest", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined)
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const social = vi.fn(async () => ok)
    const report = await runEncryptionKeyRotation({
      platformCredentials: async () => ok,
      platformAiCredentials: async () => ({ ...ok, errors: 1, rotated: 0 }),
      connectionAuthorizations: () => Promise.reject(new Error("boom")),
      socialAccountTokens: social,
    })
    expect(report.failed).toBe(true)
    expect(report.results.platformCredentials?.errors).toBe(0)
    expect(report.results.connectionAuthorizations?.errors).toBe(1)
    expect(social).toHaveBeenCalled()
  })
})
