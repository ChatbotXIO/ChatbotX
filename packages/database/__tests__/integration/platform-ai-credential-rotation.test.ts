// @vitest-environment node

/**
 * AI Platform key rotation against a real, migrated database, with real
 * AES-256-GCM (Web Crypto) under two throwaway keys: a key encrypted with the
 * old key decrypts with the new key after rotation under the SAME AAD, a
 * wrong AAD (other provider or other owner) fails, and a dry run writes
 * nothing. Skipped unless `DATABASE_URL` points at a reachable database; run
 * it with
 * `pnpm --filter @chatbotx.io/database test:db:parallel platform-ai-credential-rotation`.
 */

import { afterAll, describe, expect, test } from "vitest"
import {
  type PlatformAiCredentialCrypto,
  rotatePlatformAiCredentials,
} from "../../scripts/rotate-platform-ai-credentials"
import { db, eq, inArray } from "../../src/client"
import type { CredentialEncrypted } from "../../src/partials/credential"
import {
  type PlatformAiProvider,
  platformAiCredentialAadFor,
} from "../../src/partials/platform-ai"
import { platformAiCredentialRepository } from "../../src/repositories/platform-ai-credential"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const OLD_KID = "ai-rotation-old"
const NEW_KID = "ai-rotation-new"
const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`
const createdUserIds: string[] = []

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
const fromHex = (hex: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))

const newKey = (): Promise<CryptoKey> =>
  crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ])

/** The same blob layout as `encryptUtils` (ciphertext and tag split, hex). */
const aesCrypto = async () => {
  const keys = { [OLD_KID]: await newKey(), [NEW_KID]: await newKey() }
  const encryptWith = async (
    kid: keyof typeof keys,
    value: unknown,
    aad: string,
  ): Promise<CredentialEncrypted> => {
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const out = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv,
          tagLength: 128,
          additionalData: new TextEncoder().encode(aad),
        },
        keys[kid],
        new TextEncoder().encode(JSON.stringify(value)),
      ),
    )
    return {
      v: 1,
      kid,
      iv: toHex(iv),
      text: toHex(out.slice(0, -16)),
      tag: toHex(out.slice(-16)),
      aad,
    }
  }
  const decrypt = async (
    blob: CredentialEncrypted,
    aad: string,
  ): Promise<unknown> => {
    const key = keys[(blob.kid ?? OLD_KID) as keyof typeof keys]
    const combined = fromHex(blob.text + blob.tag)
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: fromHex(blob.iv),
        tagLength: 128,
        additionalData: new TextEncoder().encode(aad),
      },
      key,
      combined,
    )
    return JSON.parse(new TextDecoder().decode(plain))
  }
  const rotationCrypto: PlatformAiCredentialCrypto = {
    decrypt,
    encrypt: (value, aad) => encryptWith(NEW_KID, value, aad),
  }
  return { encryptWith, decrypt, rotationCrypto }
}

const createUser = async (name: string): Promise<string> => {
  const [user] = await db
    .insert(schema.userModel)
    .values({ email: `ai-rotation-${name}-${suffix}@example.test` })
    .returning({ id: schema.userModel.id })
  createdUserIds.push(user.id)
  return user.id
}

/** Only this test's rows: other keys in the database are left alone. */
const scopedRepository = (userIds: string[]) => ({
  listSecretsAfter: async (input: { afterId: string | null; limit: number }) =>
    (await platformAiCredentialRepository.listSecretsAfter(input)).filter(
      (row) => row.userId !== null && userIds.includes(row.userId),
    ),
  replaceSecretIfUnchanged:
    platformAiCredentialRepository.replaceSecretIfUnchanged.bind(
      platformAiCredentialRepository,
    ),
})

const readSecret = async (
  userId: string,
  provider: PlatformAiProvider,
): Promise<CredentialEncrypted> => {
  const row = await platformAiCredentialRepository.findByOwnerProvider({
    userId,
    provider,
  })
  if (!row) {
    throw new Error("missing test row")
  }
  return row.secret
}

describe.skipIf(!databaseUrl)("AI Platform key rotation", () => {
  afterAll(async () => {
    if (createdUserIds.length > 0) {
      // PlatformAiProvider cascades with the user.
      await db
        .delete(schema.userModel)
        .where(inArray(schema.userModel.id, createdUserIds))
    }
  })

  test("re-encrypts under the new key with the same AAD; a wrong AAD fails", async () => {
    const { encryptWith, decrypt, rotationCrypto } = await aesCrypto()
    const userId = await createUser("rotate")
    const aad = platformAiCredentialAadFor({ userId, provider: "openai" })
    await platformAiCredentialRepository.upsertKey({
      userId,
      provider: "openai",
      secret: await encryptWith(OLD_KID, { apiKey: "sk-old" }, aad),
    })

    const result = await rotatePlatformAiCredentials({
      activeKid: NEW_KID,
      batchSize: 10_000,
      crypto: rotationCrypto,
      dryRun: false,
      repository: scopedRepository([userId]),
    })
    expect(result).toMatchObject({
      rotated: 1,
      errors: 0,
      toRotate: 1,
      skippedChanged: 0,
      ownersRotated: [userId],
    })

    const rotated = await readSecret(userId, "openai")
    expect(rotated.kid).toBe(NEW_KID)
    await expect(decrypt(rotated, aad)).resolves.toEqual({ apiKey: "sk-old" })
    // Another provider, or another owner, is another AAD.
    await expect(
      decrypt(
        rotated,
        platformAiCredentialAadFor({ userId, provider: "gemini" }),
      ),
    ).rejects.toThrow()
    await expect(
      decrypt(
        rotated,
        platformAiCredentialAadFor({ userId: null, provider: "openai" }),
      ),
    ).rejects.toThrow()

    // A second run finds nothing left to rotate.
    const again = await rotatePlatformAiCredentials({
      activeKid: NEW_KID,
      batchSize: 10_000,
      crypto: rotationCrypto,
      dryRun: false,
      repository: scopedRepository([userId]),
    })
    expect(again).toMatchObject({ toRotate: 0, rotated: 0, ownersRotated: [] })
  })

  test("a dry run counts but writes nothing", async () => {
    const { encryptWith, rotationCrypto } = await aesCrypto()
    const userId = await createUser("dry-run")
    const aad = platformAiCredentialAadFor({ userId, provider: "claude" })
    const original = await encryptWith(OLD_KID, { apiKey: "sk-claude" }, aad)
    await platformAiCredentialRepository.upsertKey({
      userId,
      provider: "claude",
      secret: original,
    })

    const result = await rotatePlatformAiCredentials({
      activeKid: NEW_KID,
      batchSize: 10_000,
      crypto: rotationCrypto,
      dryRun: true,
      repository: scopedRepository([userId]),
    })
    expect(result).toMatchObject({ toRotate: 1, rotated: 0, errors: 0 })
    await expect(readSecret(userId, "claude")).resolves.toEqual(original)
  })

  test("a key saved meanwhile is not overwritten", async () => {
    const { encryptWith } = await aesCrypto()
    const userId = await createUser("changed")
    const aad = platformAiCredentialAadFor({ userId, provider: "deepseek" })
    const stale = await encryptWith(OLD_KID, { apiKey: "sk-a" }, aad)
    const fresh = await encryptWith(NEW_KID, { apiKey: "sk-b" }, aad)
    await platformAiCredentialRepository.upsertKey({
      userId,
      provider: "deepseek",
      secret: fresh,
    })
    const [row] = await db
      .select({ id: schema.platformAiProviderModel.id })
      .from(schema.platformAiProviderModel)
      .where(eq(schema.platformAiProviderModel.userId, userId))

    await expect(
      platformAiCredentialRepository.replaceSecretIfUnchanged({
        id: row.id,
        expectedSecret: stale,
        secret: stale,
      }),
    ).resolves.toBe(false)
    await expect(readSecret(userId, "deepseek")).resolves.toEqual(fresh)
  })
})
