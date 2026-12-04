import "server-only"
import { accountApiTokenService, userService } from "@chatbotx.io/business"
import { hashToken } from "@chatbotx.io/business/workspace-api-token/credentials"
import { ACCOUNT_API_TOKEN_PREFIX } from "@chatbotx.io/database/partials"
import type {
  AccountApiTokenModel,
  UserModel,
} from "@chatbotx.io/database/types"
import { ORPCError } from "@orpc/server"

export const isAccountTokenCandidate = (token: string): boolean =>
  token.startsWith(ACCOUNT_API_TOKEN_PREFIX)

/** Synthetic credential id: never stored in a workspace-token foreign key. */
export const accountCredentialId = (tokenId: string): string =>
  `account:${tokenId}`

export const invalidAccountTokenError = () =>
  new ORPCError("INVALID_CHATBOT_TOKEN", {
    status: 401,
    message: "Invalid or missing account API token",
  })

export type AccountPrincipal = {
  user: UserModel
  accountToken: AccountApiTokenModel
}

/**
 * Resolves a `cbx_acc_` bearer to its live user. Fails closed: an unknown,
 * expired or revoked token, or an account with a pending deletion request is the
 * same 401 so token state is not revealed.
 */
export const authenticateAccountBearer = async (
  bearerToken: string,
): Promise<AccountPrincipal> => {
  if (!isAccountTokenCandidate(bearerToken)) {
    throw invalidAccountTokenError()
  }
  const accountToken = await accountApiTokenService.findByTokenHash({
    tokenHash: await hashToken(bearerToken),
  })
  if (!accountToken) {
    throw invalidAccountTokenError()
  }
  if (accountToken.expiresAt && accountToken.expiresAt <= new Date()) {
    throw invalidAccountTokenError()
  }
  const user = await userService.findById(accountToken.userId)
  if (!user || user.deletionRequestedAt) {
    throw invalidAccountTokenError()
  }
  // Best-effort and throttled in the repository; never delays the request.
  accountApiTokenService.touchLastUsed(accountToken.id).catch(() => undefined)
  return { user, accountToken }
}
