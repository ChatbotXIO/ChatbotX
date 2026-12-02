/**
 * Re-encrypts every `PlatformCredential.value` (channel / payment app
 * credentials) onto the active key. Used by `rotate-encryption-key.ts`.
 */
import type { EncryptedData } from "@chatbotx.io/encryption"
import { eq } from "drizzle-orm"
import type { z } from "zod"
import { db, toLoggableDatabaseError } from "../src/client"
import {
  type CredentialByType,
  type CredentialType,
  credentialAadFor,
  credentialEncryptedSchema,
  credentialSchemas,
} from "../src/partials/credential"
import { platformCredentialModel } from "../src/schema/platform-credential"
import type { RotationGroupResult } from "./rotate-encryption-key-coordinator"

export type PlatformCredentialCrypto = {
  decrypt: <T>(
    blob: EncryptedData,
    schema: z.ZodType<T>,
    aad: string,
  ) => Promise<T>
  encrypt: (value: unknown, aad: string) => Promise<EncryptedData>
}

export type PlatformCredentialRotationRow = Pick<
  typeof platformCredentialModel.$inferSelect,
  "id" | "type" | "userId" | "value"
>

export type PlatformCredentialRotationRepository = {
  listAll: () => Promise<PlatformCredentialRotationRow[]>
  replaceValue: (props: { id: string; value: EncryptedData }) => Promise<void>
}

const defaultRepository: PlatformCredentialRotationRepository = {
  listAll: () =>
    db
      .select({
        id: platformCredentialModel.id,
        type: platformCredentialModel.type,
        userId: platformCredentialModel.userId,
        value: platformCredentialModel.value,
      })
      .from(platformCredentialModel),
  replaceValue: async ({ id, value }) => {
    await db
      .update(platformCredentialModel)
      .set({ value })
      .where(eq(platformCredentialModel.id, id))
  },
}

export const rotatePlatformCredentials = async (options: {
  activeKid: string
  crypto: PlatformCredentialCrypto
  dryRun: boolean
  repository?: PlatformCredentialRotationRepository
}): Promise<RotationGroupResult> => {
  const repository = options.repository ?? defaultRepository
  const rows = await repository.listAll()
  const result: RotationGroupResult = {
    errors: 0,
    rotated: 0,
    scanned: rows.length,
    skippedChanged: 0,
    toRotate: 0,
  }
  for (const row of rows) {
    const parsed = credentialEncryptedSchema.safeParse(row.value)
    if (!parsed.success || parsed.data.kid === options.activeKid) {
      continue
    }
    result.toRotate++
    if (options.dryRun) {
      continue
    }
    try {
      const type = row.type as CredentialType
      const aad = credentialAadFor({ userId: row.userId, type })
      const schema = credentialSchemas[type] as unknown as z.ZodType<
        CredentialByType[CredentialType]
      >
      const config = await options.crypto.decrypt(parsed.data, schema, aad)
      await repository.replaceValue({
        id: row.id,
        value: await options.crypto.encrypt(config, aad),
      })
      result.rotated++
    } catch (error) {
      console.error(
        `[id:${row.id} userId:${row.userId ?? "platform"} type:${row.type}] Failed:`,
        toLoggableDatabaseError(error),
      )
      result.errors++
    }
  }
  return result
}
