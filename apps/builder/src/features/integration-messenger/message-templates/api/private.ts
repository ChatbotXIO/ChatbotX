import { messengerMessageTemplateService } from "@chatbotx.io/business"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  listMessengerMessageTemplatesRequest,
  listMessengerMessageTemplatesResponse,
  messengerTemplateContentSetsGroupRequest,
  messengerTemplateContentSetsGroupResponse,
  messengerTemplateContentSetsOverviewRequest,
  messengerTemplateContentSetsOverviewResponse,
} from "../schema/query"

export const messengerMessageTemplateInternalAPIs = {
  listMessengerMessageTemplatesInternalAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/messenger-message-templates",
      summary: "List Messenger message templates",
      tags: ["Integrations"],
    })
    .input(listMessengerMessageTemplatesRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(listMessengerMessageTemplatesResponse)
    .handler(
      async ({ input }) =>
        await messengerMessageTemplateService.list({ where: input }),
    ),

  getMessengerTemplateContentSetsGroupInternalAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/messenger-message-templates/{id}/content-sets",
      summary: "List a Messenger template's content sets on every Page",
      tags: ["Integrations"],
    })
    .input(messengerTemplateContentSetsGroupRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(messengerTemplateContentSetsGroupResponse)
    .handler(
      async ({ input }) =>
        await messengerMessageTemplateService.listContentSetsGroup({
          workspaceId: input.workspaceId,
          id: input.id,
        }),
    ),

  listMessengerTemplateContentSetsOverviewInternalAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/messenger-message-templates/content-sets-overview",
      summary:
        "List a Messenger Page's templates with their content set coverage",
      tags: ["Integrations"],
    })
    .input(messengerTemplateContentSetsOverviewRequest)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(messengerTemplateContentSetsOverviewResponse)
    .handler(
      async ({ input }) =>
        await messengerMessageTemplateService.listContentSetsOverview(input),
    ),
}
