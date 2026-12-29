import { recoverWorkspace } from "@chatbotx.io/business/ads-lead/recovery"
import { createLeadFormReader } from "@chatbotx.io/integration-messenger/apis/leadgen"
import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger/schema"

const RECOVER_BUDGET_MILLISECONDS = 20_000

/** "Check for missed leads" for the public procedure and its builder twin: the same bounded recovery, reading each Page under its current connection. */
export const recoverLeadsOfWorkspace = (input: {
  workspaceId: string
  integrationId?: string
}) =>
  recoverWorkspace({
    workspaceId: input.workspaceId,
    integrationId: input.integrationId,
    budgetMilliseconds: RECOVER_BUDGET_MILLISECONDS,
    createReader: ({ pageId, auth }) => {
      const messenger = auth as MessengerAuthValue
      return createLeadFormReader(
        pageId,
        messenger.tokens.accessToken,
        messenger.metadata.version,
      )
    },
  })
