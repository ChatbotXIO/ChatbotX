import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  commandIssue,
  getIssue,
  listIssueEvents,
  listIssues,
} from "../lib/issue-operations"
import { intelligenceCapabilities } from "../lib/operations"
import { intelligenceErrors } from "../schema/errors"
import {
  capabilitiesResource,
  issueCommandRequest,
  issueCommandResource,
  issueDetailResource,
  issueEventsRequest,
  issueEventsResource,
  issueListRequest,
  issueListResource,
  issueRequest,
} from "../schema/issues"

const base = authorizedAPI.errors(intelligenceErrors)
const workspace = z.object({ workspaceId: zodBigintAsString() })
export const intelligenceIssuesPrivate = {
  getCapabilities: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversation-intelligence/capabilities",
      summary: "getCapabilities",
      tags: ["Conversation Intelligence"],
    })
    .input(z.object({}).extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(capabilitiesResource)
    .handler(({ context }) =>
      intelligenceCapabilities({ ...context, member: context.workspaceMember }),
    ),
  listIssues: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversations/{id}/intelligence/issues",
      summary: "listIssues",
      tags: ["Conversation Intelligence"],
    })
    .input(issueListRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(issueListResource)
    .handler(({ context, input }) =>
      listIssues({ ...context, member: context.workspaceMember }, input),
    ),
  getIssue: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversations/{id}/intelligence/issues/{issueId}",
      summary: "getIssue",
      tags: ["Conversation Intelligence"],
    })
    .input(issueRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(issueDetailResource)
    .handler(({ context, input }) =>
      getIssue({ ...context, member: context.workspaceMember }, input),
    ),
  listIssueEvents: base
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/conversations/{id}/intelligence/issues/{issueId}/events",
      summary: "listIssueEvents",
      tags: ["Conversation Intelligence"],
    })
    .input(issueEventsRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(issueEventsResource)
    .handler(({ context, input }) =>
      listIssueEvents({ ...context, member: context.workspaceMember }, input),
    ),
  commandIssue: base
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/conversations/{id}/intelligence/issues/command",
      summary: "commandIssue",
      tags: ["Conversation Intelligence"],
    })
    .input(issueCommandRequest.extend(workspace.shape))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .output(issueCommandResource)
    .handler(({ context, input: { workspaceId: _workspaceId, ...input } }) =>
      commandIssue({ ...context, member: context.workspaceMember }, input),
    ),
}
