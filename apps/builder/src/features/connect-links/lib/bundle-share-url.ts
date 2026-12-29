import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { resolveConnectLinkOrigin } from "./connect-link-url"

/** Turns a standing link's token into its shareable URL. */
export type BundleShareUrl = (token: string) => string

/**
 * Resolves the fallible part of the shareable URL (the owner and origin
 * lookups) up front, so a handler can do it BEFORE it rotates or creates a link
 * and building the URL afterwards cannot fail.
 */
export const resolveBundleShareUrl = async (
  workspace: WorkspaceModel,
): Promise<BundleShareUrl> => {
  const origin = await resolveConnectLinkOrigin(
    await resolveOwnerForWorkspace(workspace),
  )
  return (token) => new URL(`/connect-link/${token}`, origin).toString()
}
