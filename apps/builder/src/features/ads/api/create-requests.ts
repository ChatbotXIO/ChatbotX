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
import { z } from "zod"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"

const withWorkspace = z.object({ workspaceId: z.string() })
const workspaceIdOf = (input: z.infer<typeof withWorkspace>) =>
  input.workspaceId

/** Builder twins of `public-create-requests.ts`: the same service calls with the caller's workspace as plain data. */
export const adsCreateRequestsAPI = {
  getCreateRequest: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/create-requests/{requestId}",
      summary: "Get create request",
      tags: ["Ads"],
    })
    .input(getCreateRequestInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(createRequestSchema)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ input }) => getAdsCreateRequest(input)),

  resumeCreate: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/create-requests/{requestId}/resume",
      summary: "Resume create request",
      tags: ["Ads"],
    })
    .input(resumeCreateInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(createRequestSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ input }) => resumeAdsCreate(input)),

  removeCreatedParts: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/create-requests/{requestId}/remove-parts",
      summary: "Remove created parts",
      tags: ["Ads"],
    })
    .input(removeCreatedPartsInputSchema.extend(withWorkspace.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(removeCreatedPartsOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ input }) => removeAdsCreatedParts(input)),
}
