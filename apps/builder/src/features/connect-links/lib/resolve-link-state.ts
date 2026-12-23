import "server-only"
import { workspaceService } from "@chatbotx.io/business"
import {
  connectLinkService,
  deriveConnectLinkStatus,
} from "@chatbotx.io/business/connect-link"
import { connectSessionService } from "@chatbotx.io/business/connect-session"
import type { ConnectSessionTarget } from "@chatbotx.io/database/partials"
import type {
  ConnectLinkModel,
  ConnectSessionModel,
} from "@chatbotx.io/database/types"

/** What the hosted pages render for a link — never workspace data beyond its name. */
export type ConnectLinkState =
  | { kind: "invalid" }
  | { kind: "revoked" }
  | { kind: "expired" }
  | { kind: "connected" }
  | { kind: "ready"; link: ConnectLinkModel; workspaceName: string }
  | { kind: "processing"; link: ConnectLinkModel }
  | {
      kind: "selecting"
      link: ConnectLinkModel
      session: ConnectSessionModel
      targets: ConnectSessionTarget[]
    }
  | { kind: "failed"; link: ConnectLinkModel; session: ConnectSessionModel }

const TERMINAL_FAILURE = new Set(["failed", "cancelled", "expired"])

const stateForLink = async (
  link: ConnectLinkModel,
  options: { revealTargets: boolean },
): Promise<ConnectLinkState> => {
  const status = deriveConnectLinkStatus(link)
  if (status === "revoked") {
    return { kind: "revoked" }
  }
  if (status === "connected") {
    return { kind: "connected" }
  }
  if (status === "expired") {
    return { kind: "expired" }
  }
  if (status === "pending" || !link.activeSessionId) {
    const workspace = await workspaceService.findById({ id: link.workspaceId })
    return { kind: "ready", link, workspaceName: workspace.name }
  }
  const session = await connectSessionService.findById(link.activeSessionId)
  if (!session) {
    return { kind: "processing", link }
  }
  if (TERMINAL_FAILURE.has(session.status)) {
    return { kind: "failed", link, session }
  }
  // Account names are shown only to the browser that started the session.
  // Every target is returned, blocked ones included, so the picker can show
  // why an account cannot be connected instead of an empty list. The commit
  // path (`connectTargets`) still refuses a target that is not selectable.
  if (session.status === "awaiting_selection" && options.revealTargets) {
    return {
      kind: "selecting",
      link,
      session,
      targets: session.targets,
    }
  }
  return { kind: "processing", link }
}

/** Landing page: keyed by the link token, so it never reveals the picker. */
export const resolveConnectLinkState = async (
  token: string,
): Promise<ConnectLinkState> => {
  const link = await connectLinkService.findByToken(token)
  return link
    ? await stateForLink(link, { revealTargets: false })
    : { kind: "invalid" }
}

/** Continue page and picker: keyed by the browser cookie that started the session. */
export const resolveConnectLinkStateForBrowser = async (
  cookie: string | undefined,
): Promise<ConnectLinkState> => {
  const link = await connectLinkService.findByBrowserCookie(cookie)
  return link
    ? await stateForLink(link, { revealTargets: true })
    : { kind: "invalid" }
}
