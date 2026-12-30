import "server-only"

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { getTranslations } from "next-intl/server"
import { resolveLeadConnectorName } from "@/lib/workspace/resolve-lead-connector-name"
import { findLeadConnectorConnection } from "./load-lead-connector"

/** The connection to act on; it can be gone, for one removed in another tab. */
export const requireLeadConnectorConnection = async (workspaceId: string) => {
  const connection = await findLeadConnectorConnection(workspaceId)
  if (!connection) {
    const t = await getTranslations()
    const name = await resolveLeadConnectorName(workspaceId)
    throw new ChatbotXException(t("leadConnector.notConnected", { name }))
  }
  return connection
}
