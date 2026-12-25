import "server-only"

import {
  isSuperAdmin,
  tenantService,
  userQuotaService,
} from "@chatbotx.io/business"
import type { AiPlatformScope } from "@chatbotx.io/business/ai-platform"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { UserModel } from "@chatbotx.io/database/types"
import { notFound } from "next/navigation"
import { cache } from "react"
import { isCloud } from "@/env"
import { getCurrentUser } from "@/lib/auth/utils"
import type { AiPlatformScopeKind } from "./schema/action"

type AiPlatformAccess = "configuration" | "usage"

const canConfigure = cache((userId: string) =>
  userQuotaService.canConfigureResellerAi(userId),
)

const unauthorized = () =>
  new ChatbotXException("Unauthorized", "unauthorized", 403)

/**
 * The AI Platform configuration a caller may manage, derived from the session
 * only; the client sends just the screen's kind.
 * - `platform`: ChatbotX's keys and the root tenant's markup; super admin only.
 * - `reseller`: the caller's own keys and the tenant they own, which must be
 *   active (cloud only, as `/manage` is). The tenant id is never taken from
 *   input, so a reseller can never reach another tenant's configuration.
 */
export const resolveAiPlatformScope = async (
  kind: AiPlatformScopeKind,
  user: Pick<UserModel, "id">,
  access: AiPlatformAccess = "configuration",
): Promise<AiPlatformScope> => {
  if (kind === "platform") {
    if (!(await isSuperAdmin(user))) {
      throw unauthorized()
    }
    return { kind: "platform" }
  }
  if (!isCloud()) {
    throw unauthorized()
  }
  const tenant = await tenantService.findByOwner(user.id)
  if (tenant?.status !== "active") {
    throw unauthorized()
  }
  if (access === "configuration" && !(await canConfigure(user.id))) {
    throw unauthorized()
  }
  return { kind: "reseller", userId: user.id, tenantId: tenant.id }
}

/**
 * The page-side check (layouts are not an authorization boundary): the scope
 * of the signed-in user, or a 404.
 */
export const requireAiPlatformScope = async (
  kind: AiPlatformScopeKind,
  access: AiPlatformAccess = "configuration",
): Promise<AiPlatformScope> => {
  const user = await getCurrentUser()
  if (!user) {
    notFound()
  }
  try {
    return await resolveAiPlatformScope(kind, user, access)
  } catch {
    notFound()
  }
}

export const canShowResellerAiSettings = cache(async () => {
  const scope = await requireAiPlatformScope("reseller", "usage")
  return scope.kind === "reseller" && canConfigure(scope.userId)
})
