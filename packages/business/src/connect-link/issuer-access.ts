import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  connectLinkBundleRepository,
  workspaceMemberRepository,
} from "@chatbotx.io/database/repositories"
import { accountTokenIdFromCredential } from "../account-api-token/credential-id"
import {
  connectLinkIssuerNotAdminException,
  issuerCredentialGoneException,
} from "../errors"
import { oauthGrantFromCredential } from "../mcp-oauth/credential-id"
import { isWorkspaceAdminMember } from "../workspace-member/predicates"
import { isSupportConsentRequired } from "../workspace-support-access/consent"
import { hasSupportAdminAccess } from "../workspace-support-access/resolve-access"

/**
 * What a check of an issuer needs that is read from the database or the
 * license, resolved BEFORE the transaction opens (a read on a second connection
 * inside it would starve a small pool).
 */
export type IssuerPolicy = { supportConsentRequired: boolean }

export const resolveIssuerPolicy = async (): Promise<IssuerPolicy> => ({
  supportConsentRequired: await isSupportConsentRequired(),
})

/** True while `issuerUserId` is still the owner or a super admin of the workspace (locks their membership row against removal and demotion; a platform-support session has none). */
const isIssuerWorkspaceAdmin = async (
  input: { issuerUserId: string; workspaceId: string },
  tx: DatabaseClient,
  policy: IssuerPolicy,
): Promise<boolean> => {
  const member = await workspaceMemberRepository.lockMembershipForShare(
    { userId: input.issuerUserId, workspaceId: input.workspaceId },
    tx,
  )
  // No row: only a platform-support session (an owner-consented window, never
  // a stored membership) can still be an admin.
  return member
    ? isWorkspaceAdminMember(member)
    : await hasSupportAdminAccess({
        workspaceId: input.workspaceId,
        userId: input.issuerUserId,
        tx,
        supportConsentRequired: policy.supportConsentRequired,
      })
}

export type LinkIssuer = {
  workspaceId: string
  issuerUserId: string | null
  issuerTokenId: string | null
  issuerCredentialId: string | null
}

export type IssuerState =
  /** Everything that issued the link still stands. */
  | "live"
  /** The user, workspace token, account token or OAuth grant is gone, or the link names no issuer at all. */
  | "gone"
  /** The credential stands, but its person is no longer an owner or admin of the workspace. */
  | "notAdmin"

/**
 * Whether everything that issued a link still stands: the user (and, for a
 * person, their admin access to the workspace), the workspace token, the
 * account token or the MCP OAuth grant its credential id names. Each is locked
 * `FOR KEY SHARE`/`SHARE` in the order every deletion of an issuer takes them
 * (user, workspace token, account token, consent, membership, support window),
 * so a revoke either commits first (not live here) or waits for the caller's
 * transaction and then turns off what it wrote.
 */
export const lockLiveIssuer = async (
  link: LinkIssuer,
  tx: DatabaseClient,
  policy: IssuerPolicy,
): Promise<IssuerState> => {
  // Attribution must survive: a link that names no issuer is not usable.
  if (!(link.issuerUserId || link.issuerTokenId)) {
    return "gone"
  }
  const exists = await connectLinkBundleRepository.lockIssuersForKeyShare(
    {
      issuerUserId: link.issuerUserId,
      issuerTokenId: link.issuerTokenId,
      issuerAccountTokenId: accountTokenIdFromCredential(
        link.issuerCredentialId,
      ),
      issuerOauthGrant: oauthGrantFromCredential(link.issuerCredentialId),
    },
    tx,
  )
  if (!exists) {
    return "gone"
  }
  if (!link.issuerUserId) {
    return "live"
  }
  const admin = await isIssuerWorkspaceAdmin(
    { issuerUserId: link.issuerUserId, workspaceId: link.workspaceId },
    tx,
    policy,
  )
  return admin ? "live" : "notAdmin"
}

/**
 * `lockLiveIssuer` for a request that issues a new link: a gone credential is
 * the 401 the caller must drop, a person who is no longer an admin is a 403
 * (the credential itself is fine).
 */
export const requireLiveIssuer = async (
  link: LinkIssuer,
  tx: DatabaseClient,
  policy: IssuerPolicy,
): Promise<void> => {
  const state = await lockLiveIssuer(link, tx, policy)
  if (state === "gone") {
    throw issuerCredentialGoneException()
  }
  if (state === "notAdmin") {
    throw connectLinkIssuerNotAdminException()
  }
}
