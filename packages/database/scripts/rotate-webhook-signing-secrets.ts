/**
 * Re-encrypts the signing secrets of every webhook (the current one and the
 * one still in its rotation grace window) onto the active key. Used by
 * `rotate-encryption-key.ts`.
 *
 * Keyset-paginated by id, so memory stays bounded however many webhooks there
 * are. Idempotent: secrets already under the active kid are skipped. Safe
 * against a live secret rotation: a row is replaced only while its current
 * secret is still the one that was read, so a newer secret is never lost.
 */
import {
  type EncryptedData,
  encryptedDataSchema,
} from "@chatbotx.io/encryption"
import { toLoggableDatabaseError } from "../src/client"
import { webhookSigningSecretAad } from "../src/partials/webhook"
import {
  compareAndSetWebhookSigningSecret,
  listWebhookSecretRowsAfter,
  type WebhookSecretRow,
} from "../src/repositories/webhook"

const WEBHOOK_SECRET_ROTATION_BATCH_SIZE = 200

export type WebhookSecretCrypto = {
  decrypt: (blob: EncryptedData, aad: string) => Promise<string>
  encrypt: (secret: string, aad: string) => Promise<EncryptedData>
}

export type WebhookSecretRotationResult = {
  errors: number
  rotated: number
  scanned: number
  skippedChanged: number
  toRotate: number
}

type Repository = {
  compareAndSet: typeof compareAndSetWebhookSigningSecret
  listAfter: typeof listWebhookSecretRowsAfter
}

const parseStored = (stored: string | null): EncryptedData | null =>
  stored === null ? null : encryptedDataSchema.parse(JSON.parse(stored))

const needsRotation = (stored: string | null, activeKid: string): boolean => {
  const blob = parseStored(stored)
  return blob !== null && blob.kid !== activeKid
}

export const rotateWebhookSigningSecrets = async (options: {
  activeKid: string
  batchSize?: number
  crypto: WebhookSecretCrypto
  dryRun: boolean
  repository?: Repository
}): Promise<WebhookSecretRotationResult> => {
  const repository = options.repository ?? {
    compareAndSet: compareAndSetWebhookSigningSecret,
    listAfter: listWebhookSecretRowsAfter,
  }
  const batchSize = options.batchSize ?? WEBHOOK_SECRET_ROTATION_BATCH_SIZE
  const result: WebhookSecretRotationResult = {
    errors: 0,
    rotated: 0,
    scanned: 0,
    skippedChanged: 0,
    toRotate: 0,
  }

  const reencrypt = async (stored: string, aad: string): Promise<string> =>
    JSON.stringify(
      await options.crypto.encrypt(
        await options.crypto.decrypt(
          encryptedDataSchema.parse(JSON.parse(stored)),
          aad,
        ),
        aad,
      ),
    )

  const rotateRow = async (row: WebhookSecretRow): Promise<void> => {
    result.scanned++
    try {
      const isStale =
        needsRotation(row.signingSecret, options.activeKid) ||
        needsRotation(row.previousSigningSecret, options.activeKid)
      if (!isStale) {
        return
      }
      result.toRotate++
      if (options.dryRun || row.signingSecret === null) {
        return
      }
      const aad = webhookSigningSecretAad(row.workspaceId, row.id)
      const replaced = await repository.compareAndSet({
        id: row.id,
        workspaceId: row.workspaceId,
        expectedSigningSecret: row.signingSecret,
        signingSecret: await reencrypt(row.signingSecret, aad),
        previousSigningSecret:
          row.previousSigningSecret === null
            ? null
            : await reencrypt(row.previousSigningSecret, aad),
        previousSecretExpiresAt: row.previousSecretExpiresAt,
      })
      if (replaced) {
        result.rotated++
      } else {
        result.skippedChanged++
      }
    } catch (error) {
      console.error(
        `[webhookId:${row.id}] Failed:`,
        toLoggableDatabaseError(error),
      )
      result.errors++
    }
  }

  let afterId: string | null = null
  while (true) {
    const page = await repository.listAfter({ afterId, limit: batchSize })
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
