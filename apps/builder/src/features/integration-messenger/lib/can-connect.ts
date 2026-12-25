import { isCloud } from "@/env"

/**
 * Whether Messenger can be connected: the account has a Messenger platform
 * credential, or is on the cloud edition, where a workspace owner may bring
 * their own Meta app instead. A self-hosted install with no credential has no
 * app any token could belong to. Computed once per page and passed down.
 */
export const canConnectMessenger = (credential: unknown): boolean =>
  Boolean(credential) || isCloud()
