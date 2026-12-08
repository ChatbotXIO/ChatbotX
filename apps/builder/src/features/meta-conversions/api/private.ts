import {
  conversationService,
  getConversationSignalState,
} from "@chatbotx.io/business"
import { hasWorkspacePermission } from "@chatbotx.io/business/workspace-member/permissions"
import { canViewContactEmailAndPhone } from "@/features/contacts/permissions"
import { possibleErrorsOnFindingResource } from "@/lib/orpc/orpc-error-helper"
import { assertConversationAccessForCaller } from "@/lib/public-api/member-scope"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  conversationSignalStateRequest,
  conversationSignalStateResponse,
} from "../schema/manual-event"

const tags = ["Meta Conversions API"]

/**
 * Reads behind the Inbox "Send Dataset CAPI signal" popover. Sending goes
 * through a server action; the public API (`metaCapiEvents`) is the agent
 * surface and calls the same business functions.
 */
export const metaConversionsAuthenticatedAPI = {
  signalState: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversations/{conversationId}/meta-capi-signal",
      summary: "Get whether a conversation can send a Meta CAPI signal",
      tags,
    })
    .input(conversationSignalStateRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(conversationSignalStateResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ input, context }) => {
      const conversation = await assertConversationAccessForCaller(
        {
          workspace: context.workspace,
          member: context.workspaceMember,
          user: context.user,
        },
        input.conversationId,
      )
      // The inbox a composer send without `inboxId` uses; the signal goes there.
      const contactInbox =
        await conversationService.resolveContactInboxForConversation({
          conversation,
          workspaceId: input.workspaceId,
        })
      const state = await getConversationSignalState({
        workspace: context.workspace,
        contactInbox,
        // The prefilled phone or email is contact PII: gated like the inbox lists.
        includeCustomerIdentifier: canViewContactEmailAndPhone(
          context.workspaceMember.permissions,
        ),
      })
      // The send action enforces `conversions`; the popover reads it here once.
      return {
        ...state,
        canSend: hasWorkspacePermission(
          context.workspaceMember.permissions,
          "conversions",
        ),
      }
    }),
}
