/**
 * Re-encrypts all Credential rows, every `User.connectionAuthorizations`
 * entry, every social account / destination token, every AI Platform key
 * (`PlatformAiProvider.secret`), every webhook signing secret and every
 * standing connect link token from the
 * previous key to the current key.
 *
 * Usage:
 *   pnpm --filter @chatbotx.io/database rotate:encryption-key [--dry-run]
 *
 * Required env vars:
 *   ENCRYPTION_KEY      — the new (target) key hex
 *   ENCRYPTION_KEY_ID   — the new key's ID (e.g. "k2")
 *   ENCRYPTION_KEY_PREV — the previous key hex (used to decrypt existing rows)
 *
 * Workflow:
 *   1. Generate a new key:  openssl rand -hex 32
 *   2. Set ENCRYPTION_KEY_PREV=<old value of ENCRYPTION_KEY>
 *   3. Set ENCRYPTION_KEY=<new hex> and ENCRYPTION_KEY_ID=<new id>
 *   4. Run this script (--dry-run first to see row counts)
 *   5. Once complete, remove ENCRYPTION_KEY_PREV from env
 */
import { type EncryptedData, encryptUtils } from "@chatbotx.io/encryption"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { db } from "../src/client"
import {
  type CredentialByType,
  type CredentialType,
  credentialAadFor,
  credentialEncryptedSchema,
  credentialSchemas,
} from "../src/partials/credential"
import { platformCredentialModel } from "../src/schema/platform-credential"
import {
  type BundleTokenCrypto,
  rotateConnectLinkBundleTokens,
} from "./rotate-connect-link-bundle-tokens"
import {
  type ConnectionAuthorizationCrypto,
  rotateConnectionAuthorizations,
} from "./rotate-connection-authorizations"
import {
  type PlatformAiCredentialCrypto,
  rotatePlatformAiCredentials,
} from "./rotate-platform-ai-credentials"
import {
  rotateSocialAccountTokens,
  type SocialAccountTokenCrypto,
} from "./rotate-social-account-tokens"
import { rotateWebhookSigningSecrets } from "./rotate-webhook-signing-secrets"

const isDryRun = process.argv.includes("--dry-run")
const activeKid = process.env.ENCRYPTION_KEY_ID ?? "default"

const authorizationCrypto: ConnectionAuthorizationCrypto = {
  decrypt: async (blob, aad) =>
    await encryptUtils.decryptObject(blob, z.unknown(), aad),
  encrypt: async (auth, aad) => await encryptUtils.encryptObject(auth, aad),
}

const socialAccountCrypto: SocialAccountTokenCrypto = {
  decrypt: async (blob, aad) =>
    await encryptUtils.decryptObject(blob, z.unknown(), aad),
  encrypt: async (value, aad) => await encryptUtils.encryptObject(value, aad),
}

const platformAiCrypto: PlatformAiCredentialCrypto = {
  decrypt: async (blob, aad) =>
    await encryptUtils.decryptObject(blob, z.unknown(), aad),
  encrypt: async (value, aad) => await encryptUtils.encryptObject(value, aad),
}

const webhookSecretCrypto = {
  decrypt: async (blob: EncryptedData, aad: string) =>
    await encryptUtils.decryptText(blob, aad),
  encrypt: async (secret: string, aad: string) =>
    await encryptUtils.encryptText(secret, aad),
}

const bundleTokenCrypto: BundleTokenCrypto = {
  decrypt: async (blob, aad) =>
    await encryptUtils.decryptObject(blob, z.unknown(), aad),
  encrypt: async (value, aad) => await encryptUtils.encryptObject(value, aad),
}

const main = async (): Promise<void> => {
  if (!process.env.ENCRYPTION_KEY_PREV) {
    console.error(
      "Error: ENCRYPTION_KEY_PREV must be set to the previous encryption key.",
    )
    process.exit(1)
  }

  const rows = await db.select().from(platformCredentialModel)

  const toRotate = rows.filter((row) => {
    const result = credentialEncryptedSchema.safeParse(row.value)
    return result.success && result.data.kid !== activeKid
  })

  console.log(
    `Found ${toRotate.length} of ${rows.length} rows to rotate → kid="${activeKid}".`,
  )

  if (isDryRun) {
    const authorizations = await rotateConnectionAuthorizations({
      activeKid,
      dryRun: true,
      crypto: authorizationCrypto,
    })
    console.log(
      `Found ${authorizations.toRotate} connection authorization entries across ${authorizations.scanned} users to rotate.`,
    )
    const socialAccounts = await rotateSocialAccountTokens({
      activeKid,
      crypto: socialAccountCrypto,
      dryRun: true,
    })
    console.log(
      `Found ${socialAccounts.toRotate} social account tokens (of ${socialAccounts.scanned} rows) to rotate.`,
    )
    const platformAi = await rotatePlatformAiCredentials({
      activeKid,
      crypto: platformAiCrypto,
      dryRun: true,
    })
    console.log(
      `Found ${platformAi.toRotate} AI Platform keys (of ${platformAi.scanned} rows) to rotate.`,
    )
    const webhookSecrets = await rotateWebhookSigningSecrets({
      activeKid,
      crypto: webhookSecretCrypto,
      dryRun: true,
    })
    console.log(
      `Found ${webhookSecrets.toRotate} webhook signing secrets (of ${webhookSecrets.scanned} webhooks) to rotate.`,
    )
    const bundleTokens = await rotateConnectLinkBundleTokens({
      activeKid,
      crypto: bundleTokenCrypto,
      dryRun: true,
    })
    console.log(
      `Found ${bundleTokens.toRotate} connect link tokens (of ${bundleTokens.scanned} rows) to rotate.`,
    )
    console.log("Dry run — no changes written.")
    return
  }

  let rotated = 0
  let errors = 0

  for (const row of toRotate) {
    try {
      const blob = credentialEncryptedSchema.parse(row.value)
      const type = row.type as CredentialType
      const aad = credentialAadFor({ userId: row.userId, type })
      const schema = credentialSchemas[type] as unknown as z.ZodType<
        CredentialByType[CredentialType]
      >

      const config = await encryptUtils.decryptObject(blob, schema, aad)
      const newValue = await encryptUtils.encryptObject(config, aad)

      await db
        .update(platformCredentialModel)
        .set({ value: newValue })
        .where(eq(platformCredentialModel.id, row.id))

      rotated++
    } catch (error) {
      console.error(
        `[id:${row.id} userId:${row.userId ?? "platform"} type:${row.type}] Failed:`,
        error,
      )
      errors++
    }
  }

  console.log(`Rotation complete: ${rotated} rotated, ${errors} errors.`)

  const authorizations = await rotateConnectionAuthorizations({
    activeKid,
    dryRun: false,
    crypto: authorizationCrypto,
  })
  console.log(
    `Connection authorizations: ${authorizations.rotated} rotated, ${authorizations.skippedChanged} changed meanwhile, ${authorizations.errors} errors.`,
  )
  const socialAccounts = await rotateSocialAccountTokens({
    activeKid,
    crypto: socialAccountCrypto,
    dryRun: false,
  })
  console.log(
    `Social account tokens: ${socialAccounts.rotated} rotated, ${socialAccounts.skippedChanged} changed meanwhile, ${socialAccounts.errors} errors.`,
  )
  const platformAi = await rotatePlatformAiCredentials({
    activeKid,
    crypto: platformAiCrypto,
    dryRun: false,
  })
  console.log(
    `AI Platform keys: ${platformAi.rotated} rotated, ${platformAi.skippedChanged} changed meanwhile, ${platformAi.errors} errors.`,
  )
  const webhookSecrets = await rotateWebhookSigningSecrets({
    activeKid,
    crypto: webhookSecretCrypto,
    dryRun: false,
  })
  console.log(
    `Webhook signing secrets: ${webhookSecrets.rotated} rotated, ${webhookSecrets.skippedChanged} changed meanwhile, ${webhookSecrets.errors} errors.`,
  )
  const bundleTokens = await rotateConnectLinkBundleTokens({
    activeKid,
    crypto: bundleTokenCrypto,
    dryRun: false,
  })
  console.log(
    `Connect link tokens: ${bundleTokens.rotated} rotated, ${bundleTokens.skippedChanged} changed meanwhile, ${bundleTokens.errors} errors.`,
  )
  if (
    errors > 0 ||
    bundleTokens.errors > 0 ||
    authorizations.errors > 0 ||
    socialAccounts.errors > 0 ||
    platformAi.errors > 0 ||
    webhookSecrets.errors > 0
  ) {
    process.exit(1)
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Rotation failed:", error)
    process.exit(1)
  })
