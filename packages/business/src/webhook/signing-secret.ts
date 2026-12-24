import {
  generateWebhookSigningSecret,
  WEBHOOK_SECRET_ROTATION_GRACE_MS,
  WEBHOOK_SIGNING_SECRET_PREFIX,
  webhookSigningSecretAad,
} from "@chatbotx.io/database/partials"
import {
  compareAndSetWebhookSigningSecret,
  findWebhookWithSigningSecrets,
  type WebhookWithSigningSecrets,
} from "@chatbotx.io/database/repositories"
import {
  type EncryptedData,
  encryptedDataSchema,
  encryptUtils,
} from "@chatbotx.io/encryption"
import { dispatchAuditRecordSafely } from "../audit/dispatcher"
import { notFoundException } from "../errors"
import { SigningSecretGraceActiveError, WebhookRequestError } from "./errors"

/**
 * Signing secrets of outbound webhooks. The only place that decrypts them:
 * every other read of a `Webhook` is secret-free. Server-only by subpath
 * (`@chatbotx.io/business/webhook/signing-secret`): not re-exported from the
 * package index, so the builder's router graph does not load it; the worker
 * (signing) and the disclosure endpoint (reveal/rotate) import it.
 */

export { SigningSecretGraceActiveError } from "./errors"

const HMAC_ALGORITHM = { name: "HMAC", hash: "SHA-256" } as const

const toBase64 = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))

const fromBase64 = (value: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(value), (char) => char.charCodeAt(0))

type SecretOwner = { webhookId: string; workspaceId: string }

const encryptSecret = async (
  secret: string,
  owner: SecretOwner,
): Promise<string> =>
  JSON.stringify(
    await encryptUtils.encryptText(
      secret,
      webhookSigningSecretAad(owner.workspaceId, owner.webhookId),
    ),
  )

const decryptSecret = async (
  stored: string,
  owner: SecretOwner,
): Promise<string> =>
  await encryptUtils.decryptText(
    encryptedDataSchema.parse(JSON.parse(stored)) satisfies EncryptedData,
    webhookSigningSecretAad(owner.workspaceId, owner.webhookId),
  )

const concurrentRotation = () =>
  new WebhookRequestError("signingSecretConflict")

type WebhookWithCurrentSecret = WebhookWithSigningSecrets & {
  signingSecret: string
}

/**
 * The given webhook row with a current secret: one that has none yet (created
 * before signing, not backfilled) gets one. The compare-and-set writes only
 * onto NULL, so concurrent callers converge on the same secret; the row is read
 * again only after that write. `null` when the webhook was deleted meanwhile.
 */
const ensureCurrentSecret = async (
  webhook: WebhookWithSigningSecrets,
  input: SecretOwner,
): Promise<WebhookWithCurrentSecret | null> => {
  if (webhook.signingSecret) {
    return { ...webhook, signingSecret: webhook.signingSecret }
  }
  await compareAndSetWebhookSigningSecret({
    id: input.webhookId,
    workspaceId: input.workspaceId,
    expectedSigningSecret: null,
    signingSecret: await encryptSecret(generateWebhookSigningSecret(), input),
    previousSigningSecret: null,
    previousSecretExpiresAt: null,
  })
  const created = await findWebhookWithSigningSecrets({
    id: input.webhookId,
    workspaceId: input.workspaceId,
  })
  if (!created) {
    return null
  }
  if (!created.signingSecret) {
    throw concurrentRotation()
  }
  return { ...created, signingSecret: created.signingSecret }
}

/** The webhook with a current secret, or `null` when it does not exist. */
const loadWithCurrentSecret = async (
  input: SecretOwner,
): Promise<WebhookWithCurrentSecret | null> => {
  const found = await findWebhookWithSigningSecrets({
    id: input.webhookId,
    workspaceId: input.workspaceId,
  })
  return found ? await ensureCurrentSecret(found, input) : null
}

const withCurrentSecret = async (
  input: SecretOwner,
): Promise<WebhookWithCurrentSecret> => {
  const webhook = await loadWithCurrentSecret(input)
  if (!webhook) {
    throw notFoundException("Webhook not found")
  }
  return webhook
}

/** What the delivery worker needs: the live webhook state and every secret that signs right now. */
export type WebhookForDelivery = Pick<
  WebhookWithSigningSecrets,
  "active" | "disabledAt" | "id" | "pausedUntil" | "url" | "workspaceId"
> & {
  /** The current secret, plus the previous one while its grace window lasts. */
  secrets: string[]
}

export const webhookSigningSecretService = {
  /** Plaintext of the current secret, for the workspace admin who asked to see it. */
  async reveal(input: SecretOwner): Promise<string> {
    const webhook = await withCurrentSecret(input)
    const secret = await decryptSecret(webhook.signingSecret, input)
    await dispatchAuditRecordSafely(
      {
        action: "view",
        detail: `viewed the signing secret of a webhook (#${input.webhookId})`,
      },
      "[webhooks] could not audit a signing secret view",
    )
    return secret
  },

  /**
   * Replaces the secret; the old one keeps signing for 24h. An atomic
   * compare-and-set on the secret that was read: of two concurrent rotations
   * one wins and the other gets a conflict, so no secret handed out is lost.
   * Refused while the previous secret is still inside its grace window, so a
   * second rotation never cuts the first one's key short; the same condition is
   * part of the compare-and-set, so it holds against a concurrent rotation too.
   */
  async rotate(input: SecretOwner, now: Date = new Date()): Promise<string> {
    const webhook = await withCurrentSecret(input)
    const { previousSecretExpiresAt } = webhook
    if (previousSecretExpiresAt && previousSecretExpiresAt > now) {
      throw new SigningSecretGraceActiveError(previousSecretExpiresAt)
    }
    const secret = generateWebhookSigningSecret()
    const isRotated = await compareAndSetWebhookSigningSecret({
      id: input.webhookId,
      workspaceId: input.workspaceId,
      expectedSigningSecret: webhook.signingSecret,
      refuseGraceActiveAt: now,
      signingSecret: await encryptSecret(secret, input),
      previousSigningSecret: webhook.signingSecret,
      previousSecretExpiresAt: new Date(
        now.getTime() + WEBHOOK_SECRET_ROTATION_GRACE_MS,
      ),
    })
    if (!isRotated) {
      throw concurrentRotation()
    }
    await dispatchAuditRecordSafely(
      {
        action: "update",
        detail: `rotated the signing secret of a webhook (#${input.webhookId})`,
      },
      "[webhooks] could not audit a signing secret rotation",
    )
    return secret
  },

  /** Loads a webhook for one delivery, or `null` when it was deleted. */
  async loadForDelivery(
    input: SecretOwner,
    now: Date = new Date(),
  ): Promise<WebhookForDelivery | null> {
    const webhook = await loadWithCurrentSecret(input)
    if (!webhook) {
      return null
    }
    const secrets = [await decryptSecret(webhook.signingSecret, input)]
    const { previousSigningSecret, previousSecretExpiresAt } = webhook
    if (
      previousSigningSecret &&
      previousSecretExpiresAt &&
      previousSecretExpiresAt > now
    ) {
      secrets.push(await decryptSecret(previousSigningSecret, input))
    }
    return {
      id: webhook.id,
      workspaceId: webhook.workspaceId,
      url: webhook.url,
      active: webhook.active,
      pausedUntil: webhook.pausedUntil,
      disabledAt: webhook.disabledAt,
      secrets,
    }
  },
}

/**
 * Standard Webhooks `webhook-signature` value: `v1,<base64 HMAC-SHA256>` of
 * `{id}.{timestamp}.{body}` for each secret, space separated (two during a
 * rotation's grace window). `body` is the exact string that is sent.
 */
export const signWebhookBody = async (input: {
  body: string
  id: string
  secrets: readonly string[]
  timestampSeconds: number
}): Promise<string> => {
  const content = new TextEncoder().encode(
    `${input.id}.${input.timestampSeconds}.${input.body}`,
  )
  const signatures = await Promise.all(
    input.secrets.map(async (secret) => {
      const key = await crypto.subtle.importKey(
        "raw",
        fromBase64(secret.slice(WEBHOOK_SIGNING_SECRET_PREFIX.length)),
        HMAC_ALGORITHM,
        false,
        ["sign"],
      )
      const signature = await crypto.subtle.sign(HMAC_ALGORITHM, key, content)
      return `v1,${toBase64(new Uint8Array(signature))}`
    }),
  )
  return signatures.join(" ")
}
