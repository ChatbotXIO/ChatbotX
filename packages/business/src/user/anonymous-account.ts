import type { AnonymousUser } from "@chatbotx.io/database/repositories"

export type AnonymousAccountUse = "tenantOwner" | "used" | "empty"

/** What the cleanup may do with an account left by the anonymous sign-in. */
export const anonymousAccountUse = (
  account: AnonymousUser,
): AnonymousAccountUse => {
  if (account.ownsTenant) {
    return "tenantOwner"
  }
  return account.ownedWorkspaces > 0 ||
    account.memberships > 0 ||
    account.linkedAccounts > 0 ||
    account.hasQuota
    ? "used"
    : "empty"
}

/** The account changed after it was listed, so its deletion was not requested. */
export class AnonymousAccountKeptError extends Error {
  /** `undefined`: no longer anonymous, or already awaiting deletion. */
  readonly use: AnonymousAccountUse | undefined

  constructor(use: AnonymousAccountUse | undefined) {
    super("The anonymous account no longer qualifies for deletion")
    this.use = use
  }
}
