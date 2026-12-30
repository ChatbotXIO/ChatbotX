import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import { possibleErrorsOnTestingLeadConnector } from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { testLeadConnectorRequest } from "../lib/test-request"
import {
  leadConnectorTestResult,
  testLeadConnectorRequestInput,
} from "../schema"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("integrations")

export const leadConnectorPublicRouter = {
  testRequest: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/leadconnector/test-request",
      summary: "Test LeadConnector request",
      description:
        "Runs one action of the flow's LeadConnector step against the connected CRM account and returns the CRM's answer. " +
        "Write and delete actions change real data at once, without confirmation; deleting a contact also deletes its opportunities. " +
        "A contact created moments ago can take several seconds to appear in search. " +
        "No custom field and no Error Logs entry is written. " +
        "`{{variables}}` in field values need `contactId`, which also needs the `contacts` scope. " +
        "The contact's profile variables (such as `{{first_name}}`, `{{email}}`, `{{phone}}`, `{{user_tags}}`) and contact custom fields need nothing more. " +
        "Every other variable, such as bot fields, chat history, the last input, calls and signed links or tokens, also needs the `automation` scope. " +
        "`{{api_key}}` and `{{page_api_key}}` are always refused. " +
        "A test uses the contact's most recent inbox and leaves sender and post-comment variables blank. " +
        "A retry with the same `Idempotency-Key` sends nothing again and answers with `Idempotent-Replayed: true` and `responseOmitted: true`, without `body` and `errorMessage`. " +
        "A CRM error, a missing connection or a value rejected before the call is still a 200: read `status`, not only `statusCode`.",
      tags: ["Integrations"],
      // Two actions delete CRM records, so an agent confirms it as destructive.
      // Not a `POST_DELETE_PATHS` entry: that would treat reads as deletes too.
      spec: mcpSpec({ hitlPolicy: "confirm_destructive" }),
    })
    .input(testLeadConnectorRequestInput)
    .output(leadConnectorTestResult)
    .errors(possibleErrorsOnTestingLeadConnector)
    .handler(
      async ({ context, input }) =>
        await testLeadConnectorRequest({
          ...input,
          workspaceId: context.workspace.id,
          caller: context,
        }),
    ),
}
