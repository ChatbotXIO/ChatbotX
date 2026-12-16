import { aiSeriesService } from "@chatbotx.io/business"
import {
  possibleErrorsOnChangingAiSeries,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { aiSeriesOperations } from "../lib/ai-series-operations"
import { AI_SERIES_PAUSE_TOKEN_PATH } from "../lib/api-paths"
import { awaitingApprovalOperations } from "../lib/awaiting-approval-operations"
import {
  aiSeriesIdRequest,
  aiSeriesResource,
  createAiSeriesRequest,
  createAiSeriesResource,
  listAiSeriesRequest,
  listAiSeriesResource,
  listAiSeriesRunsRequest,
  listAiSeriesRunsResource,
  listAwaitingApprovalRequest,
  listAwaitingApprovalResponse,
  updateAiSeriesRequest,
} from "../schema"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("posts")
const tags = ["Posts"]
/** A token has no member: the template post records only that the API made it. */
const apiAuthor = { createdById: null, createdVia: "api" } as const

const SAFETY =
  "The AI only prepares each post as a draft that waits for a person; a person must approve it before it is published, and nothing is published or scheduled by the series itself."
const EXPIRED = "Not allowed in a workspace whose plan has expired."

/**
 * Recurring AI-written posts. Mounted next to `socialPostsPublicRouter` under
 * the same `socialPosts` name (see `routers/public.ts`); the paths sit under
 * `/v1/posts/ai/series`, with the other Posts AI procedures.
 */
export const socialPostsAiSeriesPublicRouter = {
  createAiSeries: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/series",
      summary: "Create AI post series",
      description: `Starts a series: on the schedule, the AI writes a post about \`topic\` about 24 hours before each slot. ${SAFETY} Only \`topic\` and \`schedule\` are required: \`destinations\` omitted means the destinations of the latest post that are still ready, else every ready one (422 \`noDestinationReady\`, \`destinationUnmatched\` or \`destinationAmbiguous\` with the choices; 404 for an id of another workspace); \`timezone\` omitted means the workspace's. Returns \`id\` and the next 3 slots in \`nextRuns\`. Needs an AI integration (409 \`aiNotConnected\` with a \`fix\`); the owner's own AI key pays. At most 10 series run at once (409 \`aiSeriesLimitReached\` with a \`fix\`: end one with \`socialPosts.endAiSeries\`). Send \`idempotencyKey\` to make the call safe to repeat: the same key returns the series made the first time, and reusing a key with a different topic, schedule, time zone or explicit destinations answers 409 \`socialPostKeyConflict\`. An invalid topic or schedule answers 422 telling how to correct it. ${EXPIRED} Example: \`{"topic":"weekly coffee tips","schedule":{"kind":"weekdays","weekdays":[1,3,5],"time":"09:00"}}\`.`,
      successStatus: 201,
      tags,
    })
    .input(createAiSeriesRequest)
    .output(createAiSeriesResource)
    .errors(possibleErrorsOnChangingAiSeries)
    .handler(
      async ({ context, input }) =>
        await aiSeriesOperations.create(context.workspace, apiAuthor, input),
    ),

  listAiSeries: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/posts/ai/series",
      summary: "List AI post series",
      description:
        "Lists the workspace's AI series, newest first, ended ones included, each with its topic, schedule, destinations, state and next slots. Page with `nextCursor`.",
      tags,
    })
    .input(listAiSeriesRequest)
    .output(listAiSeriesResource)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await aiSeriesService.list({
          ...input,
          workspaceId: context.workspace.id,
        }),
    ),

  getAiSeries: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/posts/ai/series/{id}",
      summary: "Get AI post series",
      description:
        "Returns one AI series: topic, schedule, destinations, `state` (`active`, `paused` or `ended`) and the next slots in `upcoming`. What happened to each slot is in `socialPosts.listAiSeriesRuns`.",
      tags,
    })
    .input(aiSeriesIdRequest)
    .output(aiSeriesResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await aiSeriesService.get({
          ...input,
          workspaceId: context.workspace.id,
        }),
    ),

  updateAiSeries: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/posts/ai/series/{id}",
      summary: "Update AI post series",
      description: `Changes the topic, the schedule or the destinations of a series that has not ended; send at least one of them, anything omitted is kept. The new schedule applies from its first slot after now. A post already prepared keeps its text. ${SAFETY} 409 \`aiSeriesEnded\` once the series has ended. ${EXPIRED}`,
      tags,
    })
    .input(updateAiSeriesRequest)
    .output(aiSeriesResource)
    .errors(possibleErrorsOnChangingAiSeries)
    .handler(
      async ({ context, input }) =>
        await aiSeriesOperations.update(context.workspace, input),
    ),

  pauseAiSeries: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: AI_SERIES_PAUSE_TOKEN_PATH,
      summary: "Pause AI post series",
      description:
        "Stops preparing posts until `socialPosts.resumeAiSeries`; the slots that pass meanwhile are not made up. Posts already prepared stay and still wait for a person. Pausing a paused series changes nothing; an ended series answers 409 `aiSeriesEnded`. Allowed in a workspace whose plan has expired.",
      tags,
    })
    .input(aiSeriesIdRequest)
    .output(aiSeriesResource)
    .errors(possibleErrorsOnChangingAiSeries)
    .handler(
      async ({ context, input }) =>
        await aiSeriesService.pause({
          ...input,
          workspaceId: context.workspace.id,
        }),
    ),

  resumeAiSeries: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/posts/ai/series/{id}/resume",
      summary: "Resume AI post series",
      description: `Starts a paused series again from its next slot after now. Resuming a series that is not paused changes nothing; an ended series answers 409 \`aiSeriesEnded\`. ${EXPIRED}`,
      tags,
    })
    .input(aiSeriesIdRequest)
    .output(aiSeriesResource)
    .errors(possibleErrorsOnChangingAiSeries)
    .handler(
      async ({ context, input }) =>
        await aiSeriesOperations.resume(context.workspace, input),
    ),

  endAiSeries: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/posts/ai/series/{id}",
      summary: "End AI post series",
      description:
        "Ends the series for good: no more posts are prepared. This cannot be undone: an ended series cannot be reopened (make a new one with `socialPosts.createAiSeries`; pause it instead if you may want it back). Posts already prepared are kept, and so are the ones that wait for approval. Ending an ended series returns its current state without an error. Allowed in a workspace whose plan has expired.",
      tags,
    })
    .input(aiSeriesIdRequest)
    .output(aiSeriesResource)
    .errors(possibleErrorsOnChangingAiSeries)
    .handler(
      async ({ context, input }) =>
        await aiSeriesService.end({
          ...input,
          workspaceId: context.workspace.id,
        }),
    ),

  listAiSeriesRuns: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/posts/ai/series/{id}/runs",
      summary: "List AI post series runs",
      description:
        "Lists what happened to each slot of a series, newest first: `slot`, `outcome` (`prepared`: a post waits for a person to approve it; `approved`, `rejected`, `expired`; `prepareFailed` with `errorCode`; `missed`), `socialPostId` (open it with `socialPosts.get`) and `needsMedia`. Page with `nextCursor`: pages share no row.",
      tags,
    })
    .input(listAiSeriesRunsRequest)
    .output(listAiSeriesRunsResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await aiSeriesService.listRuns({
          ...input,
          workspaceId: context.workspace.id,
        }),
    ),

  listAwaitingApprovalSocialPosts: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/posts/ai/waiting",
      summary: "List posts waiting for approval",
      description:
        "Lists the posts an AI series wrote that wait for a person, soonest planned time first, each with `approvalState` and `approvalSlotAt` (open one with `socialPosts.get`). `state` `pending` (default): the planned time is ahead. `expired`: the time passed unapproved. Read-only: there is no approve procedure in the API, a person approves in the Posts page (an API token cannot schedule or publish these posts: 403 `needsHumanApproval`). Page with `nextCursor`: pages share no row.",
      tags,
    })
    .input(listAwaitingApprovalRequest)
    .output(listAwaitingApprovalResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await awaitingApprovalOperations.list(context.workspace.id, input),
    ),
}
