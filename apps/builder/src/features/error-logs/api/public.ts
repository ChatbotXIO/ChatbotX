import { listErrorLogs } from "@chatbotx.io/business/error-log"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import { withPublicPaging } from "@/lib/public-api/list"
import { resolveLeadConnectorName } from "@/lib/workspace/resolve-lead-connector-name"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  listErrorLogsRequest,
  publicListErrorLogsResponse,
} from "../schema/query"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("analytics")

export const errorLogsPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/error-logs",
      summary: "List error logs",
      description:
        "Use this to inspect recent workspace failures by `keyword` before retrying the related action. Returns newest error logs first; use `token.get` to confirm the token can access diagnostics.",
      tags: ["Error Logs"],
      spec: mcpSpec({
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
        visibility: "default",
      }),
    })
    // `sort` is dropped, unlike the private table, and the order is pinned in
    // the handler instead — the same way the tags/bot-fields/broadcasts public
    // routes do it. A public list is paged by an integration that re-requests
    // page N later, so one order backed by a covering index is the whole
    // contract; there is no table header here to drive anything else.
    //
    // Note this is no longer what keeps a withheld column from being used as a
    // sort oracle — `SORTABLE_COLUMNS` (`@chatbotx.io/business/error-log-columns`) does that for both
    // routes, and `sourceId` is not selected on either. Re-exposing `sort` here
    // would be safe on that count and still wrong on paging stability.
    .input(
      withPublicPaging(
        listErrorLogsRequest.omit({ sort: true, workspaceId: true }),
      ),
    )
    .output(publicListErrorLogsResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await listErrorLogs({
          ...input,
          workspaceId: context.workspace.id,
          // Rows carry the provider id, so it stays searchable; the name the
          // workspace shows for it matches too.
          matchProviderId: true,
          leadConnectorName: input.keyword
            ? await resolveLeadConnectorName(context.workspace.id)
            : undefined,
          // Pinned here rather than left to the fallback order `listErrorLogs`
          // applies when no sort survives: paging stability on a route that
          // cannot pass `sort` is this route's contract, not something to
          // inherit from the query layer's default. Matches both that default
          // and the covering `ErrorLog_workspaceId_createdAt_idx`.
          sort: [{ id: "createdAt", desc: true }],
        }),
    ),
}
