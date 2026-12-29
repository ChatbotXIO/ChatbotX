import "server-only"

import {
  integrationWhatsappService,
  platformCredentialService,
  workspaceService,
} from "@chatbotx.io/business"
import { connectSessionService } from "@chatbotx.io/business/connect-session"
import { withFirstConnectWorkspace } from "@chatbotx.io/business/connect-session/first-workspace"
import type { DatabaseClient } from "@chatbotx.io/database/client"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { getPublicUrlFromRequest } from "@chatbotx.io/utils"
import { isBigintId } from "@chatbotx.io/utils/bigint-id"
import { notFound, redirect, unstable_rethrow } from "next/navigation"
import type { NextRequest } from "next/server"
import { startFailureErrorCode } from "@/features/channel-connect/lib/connect-error-code"
import { requireWorkspacePermission } from "@/lib/auth/require-workspace-permission"
import { getCurrentUserId } from "@/lib/auth/utils"
import { CONNECT_START_ERROR_PARAM } from "@/lib/connect-session-restore"
import { logger } from "@/lib/log"
import { resolvePlatformOwnerId } from "@/lib/platform-credential-owner"
import { buildProviderCallbackUrl } from "@/lib/provider-origin"
import {
  checkWorkspaceOwnerAccess,
  workspaceAccessDenialException,
} from "@/lib/workspace/authorize-workspace-access"
import {
  type CreateChannelErrorCode,
  ensureConnectWorkspace,
} from "@/lib/workspace/create-first-workspace"
import {
  buildFacebookOAuthDialogUrl,
  FACEBOOK_AUTH_TYPES,
  WHATSAPP_OAUTH_CALLBACK_PATH,
} from "./embedded-signup"
import {
  buildWhatsappReturnUrl,
  resolveWhatsappStartPurpose,
  WHATSAPP_SESSION_FLOWS,
} from "./session-purposes"

/** Longest return-page parameter value kept: above any destination key (200) or table search. */
const RETURN_PARAM_MAX_LENGTH = 1000

export async function startWhatsappConnect(req: NextRequest): Promise<never> {
  const params = req.nextUrl.searchParams
  const workspaceId = params.get("workspaceId") ?? undefined
  if (workspaceId) {
    await requireWorkspacePermission(workspaceId, "superAdmin")
  }
  const purpose = resolveWhatsappStartPurpose(params.get("purpose"))
  // The return page's own parameters this flow allows (CAPI: its Conversions surface and filters).
  const returnQuery = new URLSearchParams(params.get("returnQuery") ?? "")
  const pageParams: Record<string, string> = {}
  for (const name of WHATSAPP_SESSION_FLOWS[purpose].keptParams) {
    const value = returnQuery.get(name)
    if (value && value.length <= RETURN_PARAM_MAX_LENGTH) {
      pageParams[name] = value
    }
  }
  // Reconnect and CAPI act on one existing number of an existing workspace.
  const integrationId =
    purpose === "connect" ? undefined : params.get("integrationId")
  if (
    purpose !== "connect" &&
    !(workspaceId && integrationId && isBigintId(integrationId))
  ) {
    notFound()
  }
  const userId = await getCurrentUserId()
  if (!userId) {
    notFound()
  }
  const platformOwnerId = await resolvePlatformOwnerId({ userId, workspaceId })
  let targetWorkspaceId = workspaceId
  // A failed start returns to the page the flow began on with the reason, as
  // the old in-page connect showed it there: a connect keeps its own choices.
  const failurePath = (error: CreateChannelErrorCode) =>
    buildWhatsappReturnUrl(purpose, targetWorkspaceId ?? "", {
      ...pageParams,
      ...(purpose === "connect"
        ? { connectExisting: params.get("connectExisting") === "1" ? "1" : "0" }
        : {}),
      [CONNECT_START_ERROR_PARAM]: error,
    })
  let dialogUrl: string
  try {
    const credential = await platformCredentialService.resolveForOwner({
      ownerId: platformOwnerId,
      type: "whatsapp",
    })
    const configId =
      purpose === "capi"
        ? credential?.publicConfig.capiConfigId
        : credential?.publicConfig.configId
    if (
      !(
        credential?.publicConfig.clientId &&
        configId &&
        credential.publicConfig.version
      )
    ) {
      redirect(failurePath("connectFailed"))
    }
    const callbackUrl = await buildProviderCallbackUrl(
      credential,
      WHATSAPP_OAUTH_CALLBACK_PATH,
    )
    const start = async (workspace: WorkspaceModel, tx?: DatabaseClient) => {
      const denial = await checkWorkspaceOwnerAccess({
        ownerId: workspace.ownerId,
      })
      if (denial) {
        throw workspaceAccessDenialException(denial)
      }
      const existing = integrationId
        ? await integrationWhatsappService.findWorkspaceIntegration({
            id: integrationId,
            workspaceId: workspace.id,
          })
        : undefined
      if (integrationId && !existing) {
        notFound()
      }
      // A reconnect keeps the number's own onboarding screen (coexistence or Cloud API).
      const connectExisting = existing
        ? existing.isCoexist
        : params.get("connectExisting") === "1"
      await connectSessionService.cancelPendingByProvider(
        {
          workspaceId: workspace.id,
          provider: "whatsapp",
          actorUserId: userId,
        },
        tx,
      )
      const { session, nonce } = await connectSessionService.create(
        {
          workspaceId: workspace.id,
          purpose,
          actorUserId: userId,
          platformOwnerId,
          originHost: new URL(getPublicUrlFromRequest(req)).host,
          // Unbound for now: its callback already requires the signed-in starter (follow-up).
          bindToBrowser: false,
          returnUrl: buildWhatsappReturnUrl(
            purpose,
            workspace.id,
            integrationId
              ? { integrationId, ...pageParams }
              : {
                  connectExisting: connectExisting ? "1" : "0",
                  ...pageParams,
                },
          ),
          provider: "whatsapp",
        },
        tx,
      )
      return buildFacebookOAuthDialogUrl({
        state: `${session.id}.${nonce}`,
        redirectUri: callbackUrl,
        clientId: credential.publicConfig.clientId,
        configId,
        version: credential.publicConfig.version,
        connectExisting,
        // Re-ask a permission declined last time; a first connect shows them all.
        authType:
          purpose === "connect" ? undefined : FACEBOOK_AUTH_TYPES.REREQUEST,
      })
    }
    if (workspaceId) {
      const workspace = await workspaceService.findById({ id: workspaceId })
      targetWorkspaceId = workspace.id
      dialogUrl = await start(workspace)
    } else {
      dialogUrl = await withFirstConnectWorkspace(
        // A plan-limit failure returns to the WhatsApp card, not the picker.
        (tx, quota) => ensureConnectWorkspace(userId, tx, quota),
        start,
      )
    }
  } catch (err) {
    unstable_rethrow(err)
    logger.error(
      { err, workspaceId: targetWorkspaceId },
      "Failed to start WhatsApp connect",
    )
    redirect(failurePath(startFailureErrorCode(err)))
  }
  redirect(dialogUrl)
}
