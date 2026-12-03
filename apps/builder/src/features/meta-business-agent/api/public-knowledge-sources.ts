import { z } from "zod"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnMetaBusinessAgentFiles,
  possibleErrorsOnMetaBusinessAgentFileUploadRead,
  possibleErrorsOnMetaBusinessAgentRead,
  possibleErrorsOnMetaBusinessAgentWrite,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { metaBusinessAgentOperations as operations } from "../lib/operations"
import { setRetryAfterOnError } from "../lib/set-retry-after"
import { inboxIdShape, metaBusinessAgentInboxRequest } from "../schema/agent"
import {
  createdFileUploadResource,
  createFileUploadShape,
  fileIdShape,
  fileUploadStateResource,
  listFilesResponse,
  listWebsitesResponse,
  uploadIdShape,
  websiteIdShape,
  websiteInput,
  websiteResource,
} from "../schema/knowledge-sources"
import { BASE, refFrom, tags } from "./public-base"

// See `public.ts` for the scope and trial-expired rules.
const api =
  workspaceTokenAuthAPIForScope("integrations").use(setRetryAfterOnError)

const COMPLETE_ACCEPTED_STATUS = 202

export const metaBusinessAgentKnowledgeSourcesPublicRouter = {
  listWebsites: api
    .route({
      method: "GET",
      path: `${BASE}/websites`,
      summary: "List Meta AI agent websites",
      description:
        "Lists the websites Meta reads for the agent, each with its crawl `status` (`waitingToStart` and `reading` mean the crawl is still running: check again in a few seconds; `stillReading` means it has run for over an hour). Each has an `id` for `metaBusinessAgent.updateWebsite` and `metaBusinessAgent.removeWebsite`.",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(listWebsitesResponse)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(async ({ context, input }) => ({
      websites: await operations.listWebsites(refFrom(context, input)),
    })),

  addWebsite: api
    .route({
      method: "POST",
      path: `${BASE}/websites`,
      summary: "Add Meta AI agent website",
      description:
        "Has Meta read a website for the agent: `crawl: wholeSite` from a start `url` (with optional subdomain and pattern filters), or `crawl: onlyTheseUrls` with a `urls` list. Every address must be public https without a user name or password. If Meta does not confirm the result (a timeout), the list is checked and a matching website is returned instead of adding a second.",
      tags,
      successStatus: 201,
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
    })
    .input(websiteInput(inboxIdShape))
    .output(websiteResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(({ context, input }) => {
      const { inboxId, ...website } = input
      return operations.addWebsite(refFrom(context, { inboxId }), website)
    }),

  updateWebsite: api
    .route({
      method: "PUT",
      path: `${BASE}/websites/{websiteId}`,
      summary: "Update Meta AI agent website",
      description:
        "Replaces a website's settings: send every field you want to keep, because switching between `wholeSite` and `onlyTheseUrls` clears the other mode's fields. Saving restarts the crawl.",
      tags,
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
    })
    .input(websiteInput({ ...inboxIdShape, ...websiteIdShape }))
    .output(websiteResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(({ context, input }) => {
      const { inboxId, websiteId, ...website } = input
      return operations.updateWebsite(
        refFrom(context, { inboxId }),
        websiteId,
        website,
      )
    }),

  removeWebsite: api
    .route({
      method: "DELETE",
      path: `${BASE}/websites/{websiteId}`,
      summary: "Remove Meta AI agent website",
      description:
        "Stops the agent reading a website. Removing one that is already gone succeeds. Allowed on a trial-expired workspace.",
      tags,
      successStatus: 204,
    })
    .input(z.object({ ...inboxIdShape, ...websiteIdShape }))
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(async ({ context, input }) => {
      await operations.removeWebsite(refFrom(context, input), input.websiteId)
    }),

  listFiles: api
    .route({
      method: "GET",
      path: `${BASE}/files`,
      summary: "List Meta AI agent files",
      description:
        "Lists the files in the agent's knowledge, joined with the uploads this platform made. `added` only means Meta returned an id: Meta reports no reading status. An upload still in progress shows as `uploading`, a doubtful one as `outcomeUnknown` (call `metaBusinessAgent.checkFileUpload`).",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(listFilesResponse)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(async ({ context, input }) => ({
      files: await operations.listFiles(refFrom(context, input)),
    })),

  createFileUpload: api
    .route({
      method: "POST",
      path: `${BASE}/files/uploads`,
      summary: "Create Meta AI agent file upload",
      description:
        "Starts adding a file to the agent's knowledge: declare the `fileName` and exact `sizeBytes`, then PUT the bytes to the returned `uploadUrl` within 5 minutes and call `metaBusinessAgent.completeFileUpload`. At most 5 uploads per number and 10 per workspace may be unfinished at once.",
      tags,
      successStatus: 201,
    })
    .input(z.object({ ...inboxIdShape, ...createFileUploadShape }))
    .output(createdFileUploadResource)
    .errors(possibleErrorsOnMetaBusinessAgentFiles)
    .handler(({ context, input }) => {
      const { inboxId, ...file } = input
      return operations.createFileUpload(refFrom(context, { inboxId }), file)
    }),

  completeFileUpload: api
    .route({
      method: "POST",
      path: `${BASE}/files/uploads/{uploadId}/complete`,
      summary: "Complete Meta AI agent file upload",
      description:
        "Tells this platform the bytes were uploaded: the file is checked and sent to Meta in the background (HTTP 202). Safe to repeat: it returns the current state. Poll `metaBusinessAgent.getFileUpload` until `completed` or `failed`.",
      tags,
      successStatus: COMPLETE_ACCEPTED_STATUS,
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
    })
    .input(z.object({ ...inboxIdShape, ...uploadIdShape }))
    .output(fileUploadStateResource)
    .errors(possibleErrorsOnMetaBusinessAgentFiles)
    .handler(({ context, input }) =>
      operations.completeFileUpload(refFrom(context, input), input.uploadId),
    ),

  getFileUpload: api
    .route({
      method: "GET",
      path: `${BASE}/files/uploads/{uploadId}`,
      summary: "Get Meta AI agent file upload",
      description:
        "Returns where an upload is: `awaitingUpload`, `queued`, `processing`, `completed` (with the Meta `fileId`), `outcomeUnknown` or `failed` (with an `errorCode`). Reads the platform's own record only and never calls Meta.",
      tags,
    })
    .input(z.object({ ...inboxIdShape, ...uploadIdShape }))
    .output(fileUploadStateResource)
    .errors(possibleErrorsOnMetaBusinessAgentFileUploadRead)
    .handler(({ context, input }) =>
      operations.getFileUpload(refFrom(context, input), input.uploadId),
    ),

  checkFileUpload: api
    .route({
      method: "POST",
      path: `${BASE}/files/uploads/{uploadId}/check`,
      summary: "Check Meta AI agent file upload",
      description:
        "For an upload in `outcomeUnknown` (Meta may have received it) or one whose processing stalled: lists Meta's files, settles the upload as `completed` when its file is there exactly once, and returns the new state. Never uploads again. Any other state is returned unchanged.",
      tags,
    })
    .input(z.object({ ...inboxIdShape, ...uploadIdShape }))
    .output(fileUploadStateResource)
    .errors(possibleErrorsOnMetaBusinessAgentFiles)
    .handler(({ context, input }) =>
      operations.checkFileUpload(refFrom(context, input), input.uploadId),
    ),

  dismissFileUpload: api
    .route({
      method: "DELETE",
      path: `${BASE}/files/uploads/{uploadId}`,
      summary: "Dismiss failed Meta AI agent file upload",
      description:
        "Clears an upload that failed before Meta got a file (its `errorCode` is set and it has no Meta `fileId`) from the files list. Any other upload is refused: remove a file that reached Meta with `metaBusinessAgent.removeFile`. Never calls Meta. Allowed on a trial-expired workspace.",
      tags,
      successStatus: 204,
    })
    .input(z.object({ ...inboxIdShape, ...uploadIdShape }))
    .errors(possibleErrorsOnMetaBusinessAgentFiles)
    .handler(async ({ context, input }) => {
      await operations.dismissFileUpload(
        refFrom(context, input),
        input.uploadId,
      )
    }),

  removeFile: api
    .route({
      method: "DELETE",
      path: `${BASE}/files/{fileId}`,
      summary: "Remove Meta AI agent file",
      description:
        "Deletes a file from the agent's knowledge at Meta. Removing one that is already gone succeeds. Allowed on a trial-expired workspace.",
      tags,
      successStatus: 204,
    })
    .input(z.object({ ...inboxIdShape, ...fileIdShape }))
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(async ({ context, input }) => {
      await operations.removeFile(refFrom(context, input), input.fileId)
    }),
}
