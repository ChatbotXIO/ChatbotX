import "server-only"

import { connectSessionService } from "@chatbotx.io/business/connect-session"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type {
  ConnectSessionModel,
  WorkspaceModel,
} from "@chatbotx.io/database/types"
import { redirect } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { env } from "@/env"
import { setConnectSessionBindingCookie } from "@/lib/connect-session-browser-binding"
import { getOriginUrlFromHeader } from "@/lib/domain"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { resolveLeadConnectorName } from "@/lib/workspace/resolve-lead-connector-name"
import { isLeadConnectorConfigured } from "./load-lead-connector"

const signInError = async (workspaceId: string) => {
  const t = await getTranslations()
  const name = await resolveLeadConnectorName(workspaceId)
  return new ChatbotXException(t("leadConnector.errors.general", { name }))
}

/**
 * What connect and reconnect hand to the shared connect flow: the person comes
 * back to the settings row of this workspace, in the browser that started
 * (`openSignInPage` sets the cookie that proves it).
 */
export const prepareLeadConnectorSignIn = async (input: {
  workspace: WorkspaceModel
  userId: string
}) => {
  const workspaceId = input.workspace.id
  // Keeps the shared flow's own error, which names the provider id, off screen.
  if (!(await isLeadConnectorConfigured(workspaceId))) {
    throw await signInError(workspaceId)
  }
  // Abandoned attempts must not pile up toward the pending-session cap.
  await connectSessionService.cancelPendingByProvider({
    workspaceId,
    provider: "leadConnector",
    actorUserId: input.userId,
  })
  const base = (await getOriginUrlFromHeader()) || env.NEXT_PUBLIC_BUILDER_URL
  return {
    workspaceId,
    redirectUrl: new URL(
      `/space/${workspaceId}/settings/integrations/crm`,
      base,
    ).toString(),
    ownerId: await resolveOwnerForWorkspace(input.workspace),
    actor: { actorUserId: input.userId },
    bindToBrowser: true,
  }
}

/** Pins the session to this browser and sends the person to the provider's sign-in page. */
export const openSignInPage = async (
  workspaceId: string,
  {
    session,
    browserBindingSecret,
  }: {
    session: ConnectSessionModel | null
    browserBindingSecret: string | null
  },
): Promise<never> => {
  if (session?.nextAction?.type !== "open_url") {
    throw await signInError(workspaceId)
  }
  await setConnectSessionBindingCookie(session, browserBindingSecret)
  return redirect(session.nextAction.url)
}
