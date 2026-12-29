/**
 * Re-encrypts the plaintext token of every standing connect link
 * (`ConnectLinkBundle.tokenEncrypted`) onto the active key. Used by
 * `rotate-encryption-key.ts`.
 *
 * Keyset-paginated by id, so memory stays bounded however many links there
 * are. Idempotent: tokens already under the active kid are skipped. Safe
 * against a live "New link" or turn-off: a row is replaced only while its
 * ciphertext is still the one that was read. Never touches `revision`.
 */
import type { EncryptedData } from "@chatbotx.io/encryption"
import { toLoggableDatabaseError } from "../src/client"
import { connectLinkBundleTokenAad } from "../src/partials/connect-link"
import {
  type ConnectLinkBundleTokenRow,
  connectLinkBundleRepository,
} from "../src/repositories/connect-link-bundle"

const BUNDLE_TOKEN_ROTATION_BATCH_SIZE = 200

export type BundleTokenCrypto = {
  decrypt: (blob: EncryptedData, aad: string) => Promise<unknown>
  encrypt: (value: unknown, aad: string) => Promise<EncryptedData>
}

export type BundleTokenRotationResult = {
  errors: number
  rotated: number
  scanned: number
  skippedChanged: number
  toRotate: number
}

type Repository = Pick<
  typeof connectLinkBundleRepository,
  "compareAndSetToken" | "listTokenRowsAfter"
>

export const rotateConnectLinkBundleTokens = async (options: {
  activeKid: string
  batchSize?: number
  crypto: BundleTokenCrypto
  dryRun: boolean
  repository?: Repository
}): Promise<BundleTokenRotationResult> => {
  const repository = options.repository ?? connectLinkBundleRepository
  const batchSize = options.batchSize ?? BUNDLE_TOKEN_ROTATION_BATCH_SIZE
  const result: BundleTokenRotationResult = {
    errors: 0,
    rotated: 0,
    scanned: 0,
    skippedChanged: 0,
    toRotate: 0,
  }

  const rotateRow = async (row: ConnectLinkBundleTokenRow): Promise<void> => {
    result.scanned++
    try {
      if (row.tokenEncrypted.kid === options.activeKid) {
        return
      }
      result.toRotate++
      if (options.dryRun) {
        return
      }
      const aad = connectLinkBundleTokenAad(row.workspaceId, row.id)
      const replaced = await repository.compareAndSetToken({
        id: row.id,
        workspaceId: row.workspaceId,
        expected: row.tokenEncrypted,
        tokenEncrypted: await options.crypto.encrypt(
          await options.crypto.decrypt(row.tokenEncrypted, aad),
          aad,
        ),
      })
      if (replaced) {
        result.rotated++
      } else {
        result.skippedChanged++
      }
    } catch (error) {
      console.error(
        `[connectLinkBundleId:${row.id}] Failed:`,
        toLoggableDatabaseError(error),
      )
      result.errors++
    }
  }

  let afterId: string | null = null
  while (true) {
    const page = await repository.listTokenRowsAfter({
      afterId,
      limit: batchSize,
    })
    for (const row of page) {
      await rotateRow(row)
    }
    afterId = page.at(-1)?.id ?? null
    if (page.length < batchSize) {
      break
    }
  }
  return result
}
