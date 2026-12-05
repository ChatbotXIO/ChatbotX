/**
 * Synthetic credential id of an account API token. The single definition: it is
 * stored on `ConnectLink.issuerCredentialId` when a link is issued and matched
 * again when the token is deleted, so both sides must build it the same way.
 * Never stored in a workspace-token foreign key.
 */
export const accountCredentialId = (tokenId: string): string =>
  `account:${tokenId}`
