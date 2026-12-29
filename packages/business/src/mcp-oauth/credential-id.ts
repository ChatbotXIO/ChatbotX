const OAUTH_CREDENTIAL_PREFIX = "oauth:"

/**
 * Synthetic credential id of an MCP OAuth grant (one user's consent to one
 * client). The single definition: the request middleware stamps it on
 * `ConnectLinkBundle.issuerCredentialId` when a link is issued and the grant's
 * revocation matches it again, so both sides must build it the same way. Never
 * stored in a workspace-token foreign key.
 */
export const oauthCredentialId = (props: {
  clientId: string
  userId: string
}): string => `${OAUTH_CREDENTIAL_PREFIX}${props.clientId}:${props.userId}`

/** The grant behind a credential id from `oauthCredentialId`, or null for any other credential. */
export const oauthGrantFromCredential = (
  credentialId: string | null,
): { clientId: string; userId: string } | null => {
  if (!credentialId?.startsWith(OAUTH_CREDENTIAL_PREFIX)) {
    return null
  }
  const body = credentialId.slice(OAUTH_CREDENTIAL_PREFIX.length)
  // A user id never holds a colon; a client id might, so split at the last one.
  const separator = body.lastIndexOf(":")
  if (separator <= 0 || separator === body.length - 1) {
    return null
  }
  return {
    clientId: body.slice(0, separator),
    userId: body.slice(separator + 1),
  }
}
