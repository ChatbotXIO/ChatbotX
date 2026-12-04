const SYNTHETIC_ACCOUNT_CREDENTIAL_PREFIX = "account:"

const NUMERIC_ID = /^\d{1,20}$/

/**
 * Attribution columns for the calling credential: a workspace API token (a
 * numeric row id, FK-safe), an account token (synthetic id, user recorded), or
 * a user-bound credential such as MCP OAuth or mobile (user recorded).
 */
export const resolveIssuer = (context: {
  apiToken: { id: string }
  user?: { id: string }
  oauthPrincipal?: { subject: string }
}) => {
  if (context.apiToken.id.startsWith(SYNTHETIC_ACCOUNT_CREDENTIAL_PREFIX)) {
    return {
      issuerUserId: context.user?.id ?? null,
      issuerTokenId: null,
      issuerCredentialId: context.apiToken.id,
    }
  }
  if (NUMERIC_ID.test(context.apiToken.id)) {
    return {
      issuerUserId: null,
      issuerTokenId: context.apiToken.id,
      issuerCredentialId: null,
    }
  }
  // MCP OAuth sets `oauthPrincipal` but deliberately not `user`; the link needs
  // an issuing user or the visitor session can never resolve its actor.
  return {
    issuerUserId: context.user?.id ?? context.oauthPrincipal?.subject ?? null,
    issuerTokenId: null,
    issuerCredentialId: context.apiToken.id,
  }
}
