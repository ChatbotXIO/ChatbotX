import "server-only"

import { platformCredentialService } from "@chatbotx.io/business"
import { isNumericId } from "@chatbotx.io/utils"
import { notFound, redirect } from "next/navigation"
import type { NextRequest } from "next/server"
import { generateThreadsRedirectUri } from "@/features/integration-threads/libs/oauth"
import { generateTiktokRedirectUri } from "@/features/integration-tiktok/libs/tiktok"
import { generateZaloRedirectUri } from "@/features/integration-zalo/libs/zalo"
import { requireWorkspacePermission } from "@/lib/auth/require-workspace-permission"
import { getCurrentUserId } from "@/lib/auth/utils"
import { resolvePlatformOwnerId } from "@/lib/platform-credential-owner"
import { resolveCreatableChannels } from "@/lib/workspace/resolve-visible-channels"

/**
 * The consent-dialog URL of each channel started here, from its credential and
 * the workspace (none for a first channel). The credential type is the channel.
 */
const CONSENT_URL_BUILDERS = {
  threads: async (ownerId: string, workspaceId: string | undefined) => {
    const credential = await platformCredentialService.resolveForOwner({
      ownerId,
      type: "threads",
    })
    return (
      credential && (await generateThreadsRedirectUri(credential, workspaceId))
    )
  },
  zalo: async (ownerId: string, workspaceId: string | undefined) => {
    const credential = await platformCredentialService.resolveForOwner({
      ownerId,
      type: "zalo",
    })
    return (
      credential && (await generateZaloRedirectUri(credential, workspaceId))
    )
  },
  tiktok: async (ownerId: string, workspaceId: string | undefined) => {
    const credential = await platformCredentialService.resolveForOwner({
      ownerId,
      type: "tiktok",
    })
    return (
      credential && (await generateTiktokRedirectUri(credential, workspaceId))
    )
  },
} as const

type ConsentChannel = keyof typeof CONSENT_URL_BUILDERS

const isConsentChannel = (channel: string): channel is ConsentChannel =>
  Object.hasOwn(CONSENT_URL_BUILDERS, channel)

/**
 * GET body of `/channels/create/<channel>` for Threads, Zalo and TikTok, whose
 * OAuth callback still runs on a JSON `state`. That state carries a nonce
 * whose cookie is set on the way out (`withOAuthNonce`), which the
 * `/channels/create` page's render cannot do, so the page hands off here. As a
 * public GET endpoint it re-runs the page's checks: super admin of the
 * workspace when one is given, a signed-in user, the channel visible to the
 * tenant (a UI gate, like the page's), and a credential (else 404).
 */
export async function redirectToProviderConsent(
  req: NextRequest,
  channel: string,
): Promise<never> {
  if (!isConsentChannel(channel)) {
    notFound()
  }
  const workspaceId = req.nextUrl.searchParams.get("workspaceId") ?? undefined
  // An id that is not one never reaches the permission lookup or the state.
  if (workspaceId !== undefined && !isNumericId(workspaceId)) {
    notFound()
  }
  const access = workspaceId
    ? await requireWorkspacePermission(workspaceId, "superAdmin")
    : undefined

  const userId = await getCurrentUserId()
  if (!userId) {
    notFound()
  }
  const creatable = await resolveCreatableChannels(
    access?.targetWorkspace.tenantId,
  )
  if (!creatable.includes(channel)) {
    notFound()
  }

  const authUrl = await CONSENT_URL_BUILDERS[channel](
    await resolvePlatformOwnerId({ userId, workspaceId }),
    workspaceId,
  )
  if (!authUrl) {
    notFound()
  }
  redirect(authUrl)
}
