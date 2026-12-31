import { withTenant } from "@chatbotx.io/auth/tenant"
import { userService } from "@chatbotx.io/business/user"
import { auth } from "@/lib/auth/auth"
import { logger } from "@/lib/log"

/**
 * The reset page, on the domain of the mail. Relative on purpose: `auth.api`
 * checks an absolute URL against the trusted origins read when the process
 * started, which miss a domain activated since. `rewriteAuthRedirectToPublicHost`
 * keeps the redirect on the whitelabel's domain.
 */
const RESET_PAGE_PATH = "/auth/reset-password"

/**
 * The request the mail is built from: link, brand and tenant all come from the
 * host. Only these headers, never the caller's own (`Forwarded` would win over
 * `x-forwarded-host`).
 */
const buildWhitelabelRequest = (domain: string): Request =>
  new Request(`https://${domain}/api/auth/request-password-reset`, {
    method: "POST",
    headers: {
      "x-domain": domain,
      "x-forwarded-host": domain,
      "x-forwarded-proto": "https",
    },
  })

/**
 * Mails a reset link from each whitelabel `email` has an account in (at most ten,
 * verified accounts first), with that whitelabel's own link, brand and SMTP. Run
 * it after the response is sent: its duration and errors tell whether the email
 * has accounts. Never throws.
 */
export const sendSharedPasswordResets = async (
  email: string,
): Promise<void> => {
  try {
    const accounts = await userService.listWhitelabelAccountsByEmail(email)
    await Promise.all(
      accounts.map(async ({ tenantId, domain }) => {
        try {
          // Not `auth.handler`: its per-IP limit (3 per minute) would drop the
          // mails after the third whitelabel.
          await withTenant(tenantId, () =>
            auth.api.requestPasswordReset({
              body: { email, redirectTo: RESET_PAGE_PATH },
              request: buildWhitelabelRequest(domain),
              // With a `request`, better-auth returns errors as a Response.
              asResponse: false,
            }),
          )
        } catch (error) {
          // Only failures before the mail (user lookup, reset token). better-auth
          // catches a failed send (SMTP, template) and logs it without the tenant.
          logger.error(
            { err: error, tenantId },
            "Shared app password reset failed for a whitelabel",
          )
        }
      }),
    )
  } catch (error) {
    logger.error({ err: error }, "Shared app password reset failed")
  }
}
