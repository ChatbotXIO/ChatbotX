import type { AccountApiTokenScope } from "@chatbotx.io/database/partials"
import { ORPCError } from "@orpc/server"

/**
 * Throws FORBIDDEN unless the account token was explicitly issued `scope`.
 * A grant is never implied by another scope.
 */
export function assertAccountScope(
  accountToken: { scopes: readonly string[] } | undefined,
  scope: AccountApiTokenScope,
): void {
  if (!accountToken?.scopes.includes(scope)) {
    throw new ORPCError("FORBIDDEN", {
      message: `Token is not authorized for the '${scope}' scope`,
    })
  }
}
