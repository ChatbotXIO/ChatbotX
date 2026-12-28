import type { SmtpCredential } from "@chatbotx.io/database/partials"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import type { SmtpTransportOptions } from "@chatbotx.io/mail/transport"
import { tenantService } from "../enterprise/tenant/service"
import { platformCredentialService } from "../platform-credential/service"

export type PlatformSmtpTransport = SmtpTransportOptions & {
  fromEmail: string
  fromName?: string
}

/** Maps a decrypted SMTP credential config onto the transport shape every caller sends mail with. */
export const toSmtpTransport = (
  config: SmtpCredential,
): PlatformSmtpTransport => {
  const { host, port, username, password, fromEmail, fromName } = config
  return { host, port, username, password, fromEmail, fromName }
}

/**
 * Platform-wide SMTP override: the `PlatformCredential` row with `userId = NULL`
 * and `type = "smtp"`. Returns undefined when unset so callers fall back to the
 * `SMTP_SERVER` / `SMTP_FROM` env transport. Deliberately NOT gated on the
 * license: an expired license must never silently break password-reset email.
 * Writing the row is the enterprise-gated part (see the /admin/smtp action).
 */
export const resolvePlatformSmtpTransport = async (): Promise<
  PlatformSmtpTransport | undefined
> => {
  const credential = await platformCredentialService.findDecryptedPlatform({
    type: "smtp",
  })
  if (!credential) {
    return
  }
  return toSmtpTransport(credential.config)
}

/** `default` is the `SMTP_SERVER` env transport; `blocked` means send nothing. */
type TenantSmtp =
  | { kind: "transport"; transport: PlatformSmtpTransport }
  | { kind: "default" }
  | { kind: "blocked" }

/**
 * The SMTP that may email the users of `tenantId` (the recipient's
 * `User.tenantId`). A reseller tenant only ever uses the credential its owner
 * entered: without one, or when that owner delegates to the platform
 * credential, it is `blocked`, so a customer of a reseller never gets mail
 * from the platform's sender. Throws when a credential cannot be read, so a
 * database error is retried instead of passing for "not configured".
 */
export const resolveTenantSmtp = async (
  tenantId: string,
): Promise<TenantSmtp> => {
  if (tenantId === ROOT_TENANT_ID) {
    const platform = await platformCredentialService.findDecryptedPlatform({
      type: "smtp",
      strict: true,
    })
    return platform
      ? { kind: "transport", transport: toSmtpTransport(platform.config) }
      : { kind: "default" }
  }
  const tenant = await tenantService.findById(tenantId)
  if (!tenant?.ownerId) {
    return { kind: "blocked" }
  }
  const own = await platformCredentialService.findDecryptedForUser({
    userId: tenant.ownerId,
    type: "smtp",
    requireOwnCredential: true,
    strict: true,
  })
  return own
    ? { kind: "transport", transport: toSmtpTransport(own.config) }
    : { kind: "blocked" }
}
