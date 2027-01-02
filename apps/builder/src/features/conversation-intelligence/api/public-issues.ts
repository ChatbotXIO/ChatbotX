import { z } from "zod"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import { possibleErrorsOnMutatingResource } from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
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

const base = workspaceTokenAuthAPIForScope("inbox").errors(intelligenceErrors)
export const intelligenceIssuesPublic = {
  getCapabilities: base
    .route({
      method: "GET",
      path: "/v1/conversation-intelligence/capabilities",
      summary: "Get conversation intelligence capabilities",
      description:
        "Read the caller's permissions before presenting issue commands.",
      tags: ["Conversation Intelligence"],
    })
    .input(z.object({}))
    .output(capabilitiesResource)
    .handler(({ context }) => intelligenceCapabilities(context)),
  listIssues: base
    .route({
      method: "GET",
      path: "/v1/conversations/{id}/intelligence/issues",
      summary: "List customer issues",
      description:
        "Returns source-validated issues for the conversation contact and Inbox, plus standalone commitments. Use sort=priority on every page for urgent issues first. Pass nextCursor as before with section=issues. Pass nextCommitmentsCursor as commitmentsBefore with section=commitments, even when the issue page is empty.",
      tags: ["Conversation Intelligence"],
    })
    .input(issueListRequest)
    .output(issueListResource)
    .handler(({ context, input }) => listIssues(context, input)),
  getIssue: base
    .route({
      method: "GET",
      path: "/v1/conversations/{id}/intelligence/issues/{issueId}",
      summary: "Get customer issue details",
      description:
        "Read occurrences and commitments with source references. Merged issues redirect to their canonical issue.",
      tags: ["Conversation Intelligence"],
    })
    .input(issueRequest)
    .output(issueDetailResource)
    .handler(({ context, input }) => getIssue(context, input)),
  listIssueEvents: base
    .route({
      method: "GET",
      path: "/v1/conversations/{id}/intelligence/issues/{issueId}/events",
      summary: "List customer issue audit events",
      description:
        "Returns actor, reason and command history for a source-validated issue. Follow nextCursor to read older events.",
      tags: ["Conversation Intelligence"],
    })
    .input(issueEventsRequest)
    .output(issueEventsResource)
    .handler(({ context, input }) => listIssueEvents(context, input)),
  commandIssue: base
    .route({
      method: "POST",
      path: "/v1/conversations/{id}/intelligence/issues/command",
      spec: mcpSpec({ hitlPolicy: "confirm_diff", openWorldHint: false }),
      summary: "Update customer issue or commitment",
      description:
        "Correct, reopen, merge, split, move or review issues, or verify a commitment with evidence. Requires current versions, a reason and a unique operationId. Never sends customer messages.",
      tags: ["Conversation Intelligence"],
    })
    .errors(possibleErrorsOnMutatingResource)
    .input(issueCommandRequest)
    .output(issueCommandResource)
    .handler(({ context, input }) => commandIssue(context, input)),
}
