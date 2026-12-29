import {
  getAdsCreateRequest,
  removeAdsCreatedParts,
  resumeAdsCreate,
} from "@chatbotx.io/business/ads-create"
import {
  createRequestSchema,
  getCreateRequestInputSchema,
  removeCreatedPartsInputSchema,
  removeCreatedPartsOutputSchema,
  resumeCreateInputSchema,
} from "@chatbotx.io/business/ads-create/schema"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

export const GET_CREATE_REQUEST_DESCRIPTION =
  "One create request (a multi-step ad create is a request with parts, made in order: campaign, ad set, creative, ad ...): its `state`, each part's `state` and `ownership`, and what a person may do next. Poll it: `queued` and `running` are being worked on by a worker, `needsAttention` waits for a person (`canResume`, `canRemove`, `lookAgain`, `code`), `done` means every part exists and is still PAUSED (turning anything on is `ads.updateEntityStatus`, judged by the spend guard rails). A part named `unknown` or `sent` may or may not exist at the network: it is never sent again, only looked for by its marker; `notFoundYet` is a hint for a screen, not proof. A part is `adopted` when the answer was lost and the object was found by the marker our create writes at the end of its name. Needs the `ads` scope; a read-only token works."

/** `ads.getCreateRequest`, `ads.resumeCreate` and `ads.removeCreatedParts`: the builder's twins are in `create-requests.ts`. */
export const adsCreateRequestsPublicRouter = {
  getCreateRequest: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/create-requests/{requestId}",
      summary: "Get create request",
      description: GET_CREATE_REQUEST_DESCRIPTION,
      tags: ["Ads"],
    })
    .input(
      getCreateRequestInputSchema.meta({
        examples: [{ requestId: "1234567890123456789" }],
      }),
    )
    .output(createRequestSchema)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context, input }) =>
      getAdsCreateRequest({ ...input, workspaceId: context.workspace.id }),
    ),

  resumeCreate: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/create-requests/{requestId}/resume",
      summary: "Resume create request",
      description:
        "Asks the worker to continue a request that is `needsAttention`. A part that failed for good gets a new attempt (a new marker, so an object that appears late is still found and adopted, never duplicated); a part that is `sent` or `unknown` is only READ again, never sent again; several objects carrying the marker (`ambiguous`) refuse the resume until a person has looked in the network's own tool. A request that is being worked on is 409 `idempotencyKeyConflict`; one cleaned up with `ads.removeCreatedParts` is 409 `createStopped`. Answers with the request now (poll `ads.getCreateRequest`). Needs the `ads` scope and a full-access token.",
      tags: ["Ads"],
    })
    .input(
      resumeCreateInputSchema.meta({
        examples: [{ requestId: "1234567890123456789" }],
      }),
    )
    .output(createRequestSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      resumeAdsCreate({ ...input, workspaceId: context.workspace.id }),
    ),

  removeCreatedParts: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/create-requests/{requestId}/remove-parts",
      summary: "Remove created parts",
      description:
        "Deletes, at the network, the parts THIS request made, newest first, and stops the request for good (`stopped`: nothing more is ever created for it). `confirm: true` is required and the deletion cannot be undone: show a person `ads.getCreateRequest` first. Only parts with `ownership: createdHere` are deleted; an object the network returned because it already existed (`reused`) is never touched; a part the network says is still in use is kept (`inUse`); a part that may exist but was never confirmed (`unknown`, `sent`, `ambiguous`) is reported as `unresolved`, not guessed at. The answer names every part removed and every part kept with the reason. A request a worker is working on is 409. Needs the `ads` scope and a full-access token.",
      tags: ["Ads"],
    })
    .input(
      removeCreatedPartsInputSchema.meta({
        examples: [{ requestId: "1234567890123456789", confirm: true }],
      }),
    )
    .output(removeCreatedPartsOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      removeAdsCreatedParts({ ...input, workspaceId: context.workspace.id }),
    ),
}
