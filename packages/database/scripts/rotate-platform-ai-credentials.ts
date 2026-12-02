/**
 * Re-encrypts every `PlatformAiCredential.secret` onto the active key. Used by
 * `rotate-encryption-key.ts`.
 *
 * Only the `{ apiKey }` secret is decrypted and re-encrypted — `enabled`
 * is a clear column and takes no part. Keyset-paginated by id. Safe against a concurrent admin
 * save: the write is a compare-and-swap on the ciphertext that was read, and a
 * row changed meanwhile counts as `skippedChanged`, never `rotated`.
 */
import type { EncryptedData } from "@chatbotx.io/encryption"
import { toLoggableDatabaseError } from "../src/client"
import type { CredentialEncrypted } from "../src/partials/credential"
import {
  type PlatformAiCredentialSecret,
  platformAiCredentialAadFor,
} from "../src/partials/platform-ai-credential"
import { platformAiCredentialRepository } from "../src/repositories/platform-ai-credential/repository"
import type { RotationGroupResult } from "./rotate-encryption-key-coordinator"

const PLATFORM_AI_CREDENTIAL_ROTATION_BATCH_SIZE = 200

export type PlatformAiCredentialCrypto = {
  /** Must parse with `platformAiCredentialSecretSchema` (strict `{ apiKey }`). */
  decrypt: (
    blob: CredentialEncrypted,
    aad: string,
  ) => Promise<PlatformAiCredentialSecret>
  encrypt: (
    secret: PlatformAiCredentialSecret,
    aad: string,
  ) => Promise<EncryptedData>
}

type Repository = Pick<
  typeof platformAiCredentialRepository,
  "listPageForRotation" | "swapSecret"
>

export const rotatePlatformAiCredentials = async (options: {
  activeKid: string
  batchSize?: number
  crypto: PlatformAiCredentialCrypto
  dryRun: boolean
  repository?: Repository
}): Promise<RotationGroupResult> => {
  const repository = options.repository ?? platformAiCredentialRepository
  const batchSize =
    options.batchSize ?? PLATFORM_AI_CREDENTIAL_ROTATION_BATCH_SIZE
  const result: RotationGroupResult = {
    errors: 0,
    rotated: 0,
    scanned: 0,
    skippedChanged: 0,
    toRotate: 0,
  }

  let afterId: string | null = null
  while (true) {
    const page = await repository.listPageForRotation({
      afterId,
      limit: batchSize,
    })
    if (page.length === 0) {
      break
    }
    for (const row of page) {
      result.scanned++
      if (row.secret.kid === options.activeKid) {
        continue
      }
      result.toRotate++
      if (options.dryRun) {
        continue
      }
      try {
        const aad = platformAiCredentialAadFor({
          userId: row.userId,
          kind: row.kind,
          provider: row.provider,
        })
        const { apiKey } = await options.crypto.decrypt(row.secret, aad)
        const nextSecret = await options.crypto.encrypt({ apiKey }, aad)
        const swapped = await repository.swapSecret({
          id: row.id,
          previousSecret: row.secret,
          nextSecret,
        })
        if (swapped) {
          result.rotated++
        } else {
          result.skippedChanged++
        }
      } catch (error) {
        console.error(
          `[platformAiCredentialId:${row.id} ${row.kind}:${row.provider}] Failed:`,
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

  return result
}
