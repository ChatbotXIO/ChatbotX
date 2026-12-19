/**
 * Re-encrypts every `PlatformAiProvider.secret` (AI Platform provider keys)
 * onto the active key. Used by `rotate-encryption-key.ts`.
 *
 * Each blob is decrypted with the previous key and re-encrypted with the new
 * one under the SAME AAD (`platformAiCredentialAadFor`: owner + provider), so a
 * key stays bound to its owner and provider. Keyset-paginated by id;
 * idempotent (blobs already under the active kid are skipped); a key saved
 * meanwhile is never overwritten (compare-and-swap on the old ciphertext).
 *
 * The business read cache holds raw rows (ciphertext under the OLD kid). Once
 * `ENCRYPTION_KEY_PREV` is gone those no longer decrypt, so the caller drops
 * the cache tag of every owner whose row was rotated (`ownersRotated`).
 */
import type { EncryptedData } from "@chatbotx.io/encryption"
import { toLoggableDatabaseError } from "../src/client"
import {
  type CredentialEncrypted,
  credentialEncryptedSchema,
} from "../src/partials/credential"
import {
  platformAiCredentialAadFor,
  platformAiProviders,
} from "../src/partials/platform-ai"
import { platformAiCredentialRepository } from "../src/repositories/platform-ai-credential/repository"

const PLATFORM_AI_ROTATION_BATCH_SIZE = 200

export type PlatformAiCredentialCrypto = {
  decrypt: (blob: EncryptedData, aad: string) => Promise<unknown>
  encrypt: (value: unknown, aad: string) => Promise<EncryptedData>
}

export type PlatformAiRotationResult = {
  errors: number
  rotated: number
  scanned: number
  skippedChanged: number
  toRotate: number
  /** Owners (`null` = ChatbotX) whose cached row must be dropped. */
  ownersRotated: (string | null)[]
}

type Repository = Pick<
  typeof platformAiCredentialRepository,
  "listSecretsAfter" | "replaceSecretIfUnchanged"
>

export const rotatePlatformAiCredentials = async (options: {
  activeKid: string
  batchSize?: number
  crypto: PlatformAiCredentialCrypto
  dryRun: boolean
  repository?: Repository
}): Promise<PlatformAiRotationResult> => {
  const repository = options.repository ?? platformAiCredentialRepository
  const batchSize = options.batchSize ?? PLATFORM_AI_ROTATION_BATCH_SIZE
  const result: PlatformAiRotationResult = {
    errors: 0,
    rotated: 0,
    scanned: 0,
    skippedChanged: 0,
    toRotate: 0,
    ownersRotated: [],
  }
  const owners = new Set<string | null>()

  let afterId: string | null = null
  while (true) {
    const page = await repository.listSecretsAfter({
      afterId,
      limit: batchSize,
    })
    if (page.length === 0) {
      break
    }
    for (const row of page) {
      result.scanned++
      const parsed = credentialEncryptedSchema.safeParse(row.secret)
      if (parsed.success && parsed.data.kid === options.activeKid) {
        continue
      }
      result.toRotate++
      if (options.dryRun) {
        continue
      }
      try {
        const blob = credentialEncryptedSchema.parse(row.secret)
        const userId = row.userId ?? null
        const aad = platformAiCredentialAadFor({
          userId,
          provider: platformAiProviders.parse(row.provider),
        })
        const secret: CredentialEncrypted = await options.crypto.encrypt(
          await options.crypto.decrypt(blob, aad),
          aad,
        )
        const replaced = await repository.replaceSecretIfUnchanged({
          id: row.id,
          expectedSecret: blob,
          secret,
        })
        if (replaced) {
          result.rotated++
          owners.add(userId)
        } else {
          result.skippedChanged++
        }
      } catch (error) {
        console.error(
          `[platformAiCredentialId:${row.id} userId:${row.userId ?? "platform"} provider:${row.provider}] Failed:`,
          toLoggableDatabaseError(error),
        )
        result.errors++
      }
    }
    afterId = page.at(-1)?.id ?? null
    if (page.length < batchSize) {
      break
    }
  }

  result.ownersRotated = [...owners]
  return result
}
