const ACCOUNT_CREDENTIAL_PREFIX = "account:"

/**
 * Synthetic credential id of an account API token. The single definition: it is
 * stored on `ConnectLink.issuerCredentialId` when a link is issued and matched
 * again when the token is deleted, so both sides must build it the same way.
 * Never stored in a workspace-token foreign key.
 */
export const accountCredentialId = (tokenId: string): string =>
  `${ACCOUNT_CREDENTIAL_PREFIX}${tokenId}`

/** The token id behind a credential id from `accountCredentialId`, or null for any other credential. */
export const accountTokenIdFromCredential = (
  credentialId: string | null,
): string | null =>
  credentialId?.startsWith(ACCOUNT_CREDENTIAL_PREFIX)
    ? credentialId.slice(ACCOUNT_CREDENTIAL_PREFIX.length)
    : null
