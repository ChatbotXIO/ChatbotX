import {
  tiktokIntegrationService,
  userService,
  workspaceService,
} from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { TiktokCredential } from "@chatbotx.io/database/partials"
import type { TiktokAuthValue } from "@chatbotx.io/integration-tiktok"
import { integrations } from "@/integration"
import { logger } from "@/lib/log"
import { getGuestClientIp } from "@/lib/rate-limit/guest-rate-limit"

export async function connectTiktokHandler({
  tiktokSettings,
  workspaceId,
  userId,
  req,
  redirectUrl,
}: {
  tiktokSettings: TiktokCredential
  workspaceId: string
  userId: string
  req: Request
  redirectUrl: string
}) {
  const authValue = (await integrations.tiktok.handleRequest?.({
    config: {
      ...tiktokSettings,
      redirectUrl,
    },
    req,
  })) as TiktokAuthValue

  await userService.recordConnectionAuthorization({
    userId,
    provider: "tiktok",
    auth: authValue,
    phase: "authorizationObtained",
    workspaceId,
  })

  const openId = authValue.metadata.openId
  const displayName = authValue.metadata.displayName
  const username = authValue.metadata.username

  const { ownerId } = await workspaceService.findById({ id: workspaceId })

  try {
    const { wasCreated, integration } = await tiktokIntegrationService.connect({
      workspaceId,
      ownerId,
      openId,
      username,
      displayName,
      auth: authValue,
    })

    if (!integration) {
      return
    }

    if (wasCreated) {
      await auditService.record({
        userId,
        workspaceId,
        action: "connect",
        detail: `connected a new TikTok channel (#${integration.id})`,
        ipAddress: getGuestClientIp(req.headers),
        userAgent: req.headers.get("user-agent") ?? undefined,
      })
    } else {
      await auditService.record({
        userId,
        workspaceId,
        action: "update",
        detail: `reconnected the TikTok channel (#${integration.id})`,
        ipAddress: getGuestClientIp(req.headers),
        userAgent: req.headers.get("user-agent") ?? undefined,
      })
    }
  } catch (error) {
    // The OAuth callback turns these codes into a toast; only this line says
    // which account and workspace were refused, which is what a support
    // answer for "I cannot connect my TikTok" needs.
    if (error instanceof ChatbotXException) {
      logger.warn(
        { err: error, code: error.code, workspaceId, openId },
        "Refused TikTok connect",
      )
    }
    throw error
  }
}
