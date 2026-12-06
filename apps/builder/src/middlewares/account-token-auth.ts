import { withAuditContext } from "@chatbotx.io/business/audit"
import { ORPCError } from "@orpc/server"
import {
  accountCredentialId,
  authenticateAccountBearer,
  invalidAccountTokenError,
  isAccountTokenCandidate,
} from "@/lib/account-token/account-token-credential"
import { toSessionUser } from "@/lib/mobile-auth/resolve-mobile-principal"
import { assertApiNotRateLimited } from "@/lib/rate-limit/api-rate-limit"
import { getGuestClientIp } from "@/lib/rate-limit/guest-rate-limit"
import { isReadOnlyTokenAllowedMethod } from "@/lib/workspace/authorize-workspace-access"
import { base } from "./context"
import {
  assertPreAuthNotRateLimited,
  extractBearer,
} from "./workspace-token-auth"

/**
 * Auth for the account-level `/v1/workspaces` surface: an account API token
 * (`cbx_acc_`) acting as its user, with no workspace selected. Workspace
 * API tokens, mobile JWTs and MCP OAuth tokens are refused: these operations
 * belong to an account, which no workspace-bound credential may act for.
 * Scope enforcement is per route (`requireAccountScope` in `@/orpc`).
 */
export const accountTokenAuthMiddleware = base.middleware(
  async ({ context, next, procedure }) => {
    const bearerToken = extractBearer(context.headers)
    if (!(bearerToken && isAccountTokenCandidate(bearerToken))) {
      throw invalidAccountTokenError()
    }

    // IP-keyed gate first, so a guessing flood never pays for a hash + lookup.
    await assertPreAuthNotRateLimited(context.headers, context.resHeaders)
    const { user, accountToken } = await authenticateAccountBearer(bearerToken)

    await assertApiNotRateLimited({
      scope: "account-token-rate-limit",
      key: accountToken.id,
      resHeaders: context.resHeaders,
    })

    const method = procedure["~orpc"].route.method
    const path = procedure["~orpc"].route.path
    if (
      accountToken.permission === "read_only" &&
      !isReadOnlyTokenAllowedMethod(method, path)
    ) {
      throw new ORPCError("FORBIDDEN", {
        message: "Read-only token cannot perform this operation",
      })
    }

    return await withAuditContext(
      {
        userId: user.id,
        // No workspace yet: the handler scopes each write to one it owns.
        workspaceId: undefined,
        ipAddress: getGuestClientIp(context.headers),
        userAgent: context.headers.get("user-agent") ?? undefined,
        source: `account-token:${accountToken.id}`,
      },
      () =>
        next({
          context: {
            user: toSessionUser(user),
            accountToken: {
              id: accountToken.id,
              userId: accountToken.userId,
              permission: accountToken.permission,
              scopes: accountToken.scopes,
            },
            apiCredentialId: accountCredentialId(accountToken.id),
          },
        }),
    )
  },
)
