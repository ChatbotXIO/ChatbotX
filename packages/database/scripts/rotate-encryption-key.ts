/**
 * Re-encrypts all PlatformCredential and PlatformAiCredential rows, every `User.connectionAuthorizations`
 * entry and every social account / destination token from the previous key to
 * the current key.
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
import { encryptUtils } from "@chatbotx.io/encryption"
import { z } from "zod"
import { platformAiCredentialSecretSchema } from "../src/partials/platform-ai-credential"
import {
  type ConnectionAuthorizationCrypto,
  rotateConnectionAuthorizations,
} from "./rotate-connection-authorizations"
import { runEncryptionKeyRotation } from "./rotate-encryption-key-coordinator"
import { rotatePlatformAiCredentials } from "./rotate-platform-ai-credentials"
import { rotatePlatformCredentials } from "./rotate-platform-credentials"
import {
  rotateSocialAccountTokens,
  type SocialAccountTokenCrypto,
} from "./rotate-social-account-tokens"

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

const main = async (): Promise<void> => {
  if (!process.env.ENCRYPTION_KEY_PREV) {
    console.error(
      "Error: ENCRYPTION_KEY_PREV must be set to the previous encryption key.",
    )
    process.exit(1)
  }

  const dryRun = isDryRun
  const report = await runEncryptionKeyRotation({
    platformCredentials: () =>
      rotatePlatformCredentials({
        activeKid,
        dryRun,
        crypto: {
          decrypt: (blob, schema, aad) =>
            encryptUtils.decryptObject(blob, schema, aad),
          encrypt: (value, aad) => encryptUtils.encryptObject(value, aad),
        },
      }),
    platformAiCredentials: () =>
      rotatePlatformAiCredentials({
        activeKid,
        dryRun,
        crypto: {
          // Only `{ apiKey }` is ever decrypted and re-encrypted.
          decrypt: (blob, aad) =>
            encryptUtils.decryptObject(
              blob,
              platformAiCredentialSecretSchema,
              aad,
            ),
          encrypt: (secret, aad) =>
            encryptUtils.encryptObject(
              platformAiCredentialSecretSchema.parse(secret),
              aad,
            ),
        },
      }),
    connectionAuthorizations: () =>
      rotateConnectionAuthorizations({
        activeKid,
        dryRun,
        crypto: authorizationCrypto,
      }),
    socialAccountTokens: () =>
      rotateSocialAccountTokens({
        activeKid,
        crypto: socialAccountCrypto,
        dryRun,
      }),
  })

  if (dryRun) {
    console.log("Dry run — no changes written.")
    return
  }
  if (report.failed) {
    console.error(
      "Rotation finished with errors. Keep ENCRYPTION_KEY_PREV set and re-run.",
    )
    process.exit(1)
  }
  console.log("Rotation complete. ENCRYPTION_KEY_PREV can now be removed.")
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Rotation failed:", error)
    process.exit(1)
  })
