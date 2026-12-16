import {
  aiMediaJobService,
  socialPostAiStatusService,
  socialPostPlanService,
} from "@chatbotx.io/business"
import { z } from "zod"
import {
  possibleErrorsOnChangingPlan,
  possibleErrorsOnCreatingDraftPost,
  possibleErrorsOnCreatingMedia,
  possibleErrorsOnFindingResource,
  possibleErrorsOnGeneratingPostText,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnRebuildingPageProfile,
  possibleErrorsOnResearch,
  possibleErrorsOnSavingOccasion,
  possibleErrorsOnStudioAi,
  possibleErrorsOnStudioPlan,
  possibleErrorsOnStudioReading,
  possibleErrorsOnUpdatingPageProfile,
} from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { getAiChoicesFor, updateAiChoicesFor } from "../lib/ai-choices"
import {
  AI_MEDIA_CANCEL_POST_PATH,
  AI_REVIEW_POST_PATH,
} from "../lib/api-paths"
import { generatePostText } from "../lib/generate-post-text"
import { createMedia } from "../lib/media-job"
import {
  deleteOccasionFor,
  listOccasionsFor,
  saveOccasionFor,
} from "../lib/occasions"
import {
  getPageProfileFor,
  rebuildPageProfileFor,
  updatePageProfileFor,
} from "../lib/page-profile"
import { createPlanFor, replacePlanItemFor } from "../lib/plan"
import {
  assistantFor,
  autoDraftFor,
  createDraftPostFor,
  draftFromIdeaFor,
  researchFor,
  reviewDraftFor,
  suggestCarouselFor,
  suggestIdeasFor,
  suggestOpeningsFor,
  suggestTimesFor,
  writeVideoPromptFor,
} from "../lib/studio"
import {
  checkUpdatePageProfileRequest,
  getPageProfileFields,
  pageProfileResource,
  rebuildPageProfileFields,
  rebuildPageProfileResource,
  updatePageProfileFields,
} from "../page-profile-schema"
import {
  assistantFields,
  assistantResource,
  autoDraftFields,
  autoDraftResource,
  checkCreateDraftPostRequest,
  checkGeneratePostTextRequest,
  checkModelChoice,
  checkSuggestOpeningsRequest,
  createDraftPostFields,
  createDraftPostResource,
  createMediaRequest,
  createMediaResource,
  createPlanFields,
  createPlanResource,
  deleteOccasionFields,
  deleteOccasionResource,
  draftFromIdeaFields,
  draftFromIdeaResource,
  generatePostTextFields,
  generatePostTextResource,
  getAiChoicesFields,
  getAiChoicesResource,
  getStatusFields,
  getStatusResource,
  listOccasionsFields,
  listOccasionsResource,
  listPlansFields,
  listPlansResource,
  mediaJobIdFields,
  mediaJobResource,
  ownDateResource,
  planIdFields,
  planItemIdFields,
  planItemResource,
  planResource,
  replacePlanItemFields,
  researchFields,
  researchResource,
  reviewDraftFields,
  reviewDraftResource,
  saveOccasionFields,
  suggestCarouselFields,
  suggestCarouselResource,
  suggestIdeasFields,
  suggestIdeasResource,
  suggestOpeningsFields,
  suggestOpeningsResource,
  suggestTimesFields,
  suggestTimesResource,
  updateAiChoicesFields,
  updateAiChoicesResource,
  writeVideoPromptFields,
  writeVideoPromptResource,
} from "../schema"

/** The session caller: the member is the actor and the replay key is per member. */
const studioCaller = (
  context: {
    user: { id: string }
    workspace: {
      id: string
      ownerId: string
      targetCountry: string | null
      timezone: string
    }
  },
  signal?: AbortSignal,
) => ({
  actorId: context.user.id,
  caller: `user:${context.user.id}`,
  signal,
  workspace: context.workspace,
})

const BASE = "/workspaces/{workspaceId}/social-posts/ai"

/** The composer's session procedure: same function as the public API, behind the `broadcast` page permission. */
export const socialPostsAiAPIs = {
  privateGeneratePostTextAPI: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/social-posts/ai/generate",
      summary: "Write post text with AI",
      tags: ["Posts"],
    })
    .input(
      generatePostTextFields
        .extend({ workspaceId: z.string() })
        .superRefine(checkGeneratePostTextRequest),
    )
    .output(generatePostTextResource)
    .errors(possibleErrorsOnGeneratingPostText)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await generatePostText({
        actorId: context.user.id,
        request,
        workspace: context.workspace,
      })
    }),

  privateSuggestIdeasAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/ideas`,
      summary: "Suggest 5 post ideas",
      tags: ["Posts"],
    })
    .input(
      suggestIdeasFields
        .extend({ workspaceId: z.string() })
        .superRefine(checkModelChoice),
    )
    .output(suggestIdeasResource)
    .errors(possibleErrorsOnStudioAi)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await suggestIdeasFor(studioCaller(context), request)
    }),

  privateAssistantAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/assistant`,
      summary: "Ask posts assistant",
      tags: ["Posts"],
    })
    .input(
      assistantFields
        .extend({ workspaceId: z.string() })
        .superRefine(checkModelChoice),
    )
    .output(assistantResource)
    .errors(possibleErrorsOnStudioAi)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await assistantFor(
        {
          ...studioCaller(context),
          author: { createdById: context.user.id, createdVia: "ui" },
        },
        request,
      )
    }),

  privateResearchAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/research`,
      summary: "Research topic on web",
      tags: ["Posts"],
    })
    .input(
      researchFields
        .extend({ workspaceId: z.string() })
        .superRefine(checkModelChoice),
    )
    .output(researchResource)
    .errors(possibleErrorsOnResearch)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await researchFor(studioCaller(context), request)
    }),

  privateSuggestOpeningsAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/openings`,
      summary: "Suggest 3 opening lines",
      tags: ["Posts"],
    })
    .input(
      suggestOpeningsFields
        .extend({ workspaceId: z.string() })
        .superRefine(checkSuggestOpeningsRequest),
    )
    .output(suggestOpeningsResource)
    .errors(possibleErrorsOnStudioAi)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await suggestOpeningsFor(studioCaller(context), request)
    }),

  privateSuggestCarouselAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/carousel`,
      summary: "Suggest carousel slides for post",
      tags: ["Posts"],
    })
    .input(
      suggestCarouselFields
        .extend({ workspaceId: z.string() })
        .superRefine(checkModelChoice),
    )
    .output(suggestCarouselResource)
    .errors(possibleErrorsOnStudioAi)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await suggestCarouselFor(studioCaller(context), request)
    }),

  privateWriteVideoPromptAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/video-prompt`,
      summary: "Write shot description for AI video",
      tags: ["Posts"],
    })
    .input(
      writeVideoPromptFields
        .extend({ workspaceId: z.string() })
        .superRefine(checkModelChoice),
    )
    .output(writeVideoPromptResource)
    .errors(possibleErrorsOnStudioAi)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await writeVideoPromptFor(studioCaller(context), request)
    }),

  privateDraftFromIdeaAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/draft`,
      summary: "Write post per network from idea",
      tags: ["Posts"],
    })
    .input(
      draftFromIdeaFields
        .extend({ workspaceId: z.string() })
        .superRefine(checkModelChoice),
    )
    .output(draftFromIdeaResource)
    .errors(possibleErrorsOnStudioAi)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await draftFromIdeaFor(studioCaller(context), request)
    }),

  privateSuggestTimesAPI: authorizedAPI
    .route({
      method: "GET",
      path: `${BASE}/time-suggestions`,
      summary: "Suggest up to 3 posting times",
      tags: ["Posts"],
    })
    .input(suggestTimesFields.extend({ workspaceId: z.string() }))
    .output(suggestTimesResource)
    .errors(possibleErrorsOnStudioReading)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await suggestTimesFor(context.workspace, request)
    }),

  privateReviewDraftAPI: authorizedAPI
    .route({
      method: "POST",
      path: AI_REVIEW_POST_PATH,
      summary: "Check draft before saving",
      tags: ["Posts"],
    })
    .input(reviewDraftFields.extend({ workspaceId: z.string() }))
    .output(reviewDraftResource)
    .errors(possibleErrorsOnMutatingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await reviewDraftFor(context.workspace, request)
    }),

  privateAutoDraftAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/auto-draft`,
      summary: "Choose idea and write post with AI",
      tags: ["Posts"],
    })
    .input(
      autoDraftFields
        .extend({ workspaceId: z.string() })
        .superRefine(checkModelChoice),
    )
    .output(autoDraftResource)
    .errors(possibleErrorsOnStudioAi)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input, signal }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await autoDraftFor(studioCaller(context, signal), request)
    }),

  privateCreateDraftPostAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/draft-post`,
      summary: "Write draft post from one sentence",
      tags: ["Posts"],
    })
    .input(
      createDraftPostFields
        .extend({ workspaceId: z.string() })
        .superRefine(checkCreateDraftPostRequest),
    )
    .output(createDraftPostResource)
    .errors(possibleErrorsOnCreatingDraftPost)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await createDraftPostFor(
        {
          ...studioCaller(context),
          author: { createdById: context.user.id, createdVia: "ui" },
        },
        request,
      )
    }),

  privateCreatePlanAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/plans`,
      summary: "Plan posts for next 7 or 30 days",
      tags: ["Posts"],
    })
    .input(
      createPlanFields
        .extend({ workspaceId: z.string() })
        .superRefine(checkModelChoice),
    )
    .output(createPlanResource)
    .errors(possibleErrorsOnStudioPlan)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await createPlanFor(
        { ...studioCaller(context), createdBy: context.user.id },
        request,
      )
    }),

  privateListPlansAPI: authorizedAPI
    .route({
      method: "GET",
      path: `${BASE}/plans`,
      summary: "List content plans",
      tags: ["Posts"],
    })
    .input(listPlansFields.extend({ workspaceId: z.string() }))
    .output(listPlansResource)
    .errors(possibleErrorsOnFindingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await socialPostPlanService.list({
        ...request,
        workspaceId: context.workspace.id,
      })
    }),

  privateGetPlanAPI: authorizedAPI
    .route({
      method: "GET",
      path: `${BASE}/plans/{id}`,
      summary: "Read content plan",
      tags: ["Posts"],
    })
    .input(planIdFields.extend({ workspaceId: z.string() }))
    .output(planResource)
    .errors(possibleErrorsOnFindingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(
      async ({ context, input }) =>
        await socialPostPlanService.get({
          planId: input.id,
          workspaceId: context.workspace.id,
        }),
    ),

  privateSkipPlanItemAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/plans/{id}/items/{itemId}/skip`,
      summary: "Leave one line out of plan",
      tags: ["Posts"],
    })
    .input(planItemIdFields.extend({ workspaceId: z.string() }))
    .output(planItemResource)
    .errors(possibleErrorsOnChangingPlan)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(
      async ({ context, input }) =>
        await socialPostPlanService.skipItem({
          itemId: input.itemId,
          planId: input.id,
          workspaceId: context.workspace.id,
        }),
    ),

  privateRestorePlanItemAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/plans/{id}/items/{itemId}/restore`,
      summary: "Take skipped plan line back",
      tags: ["Posts"],
    })
    .input(planItemIdFields.extend({ workspaceId: z.string() }))
    .output(planItemResource)
    .errors(possibleErrorsOnChangingPlan)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(
      async ({ context, input }) =>
        await socialPostPlanService.restoreItem({
          itemId: input.itemId,
          planId: input.id,
          workspaceId: context.workspace.id,
        }),
    ),

  privateReplacePlanItemAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/plans/{id}/items/{itemId}/replace`,
      summary: "Get another idea for one plan line",
      tags: ["Posts"],
    })
    .input(
      replacePlanItemFields
        .extend({ workspaceId: z.string() })
        .superRefine(checkModelChoice),
    )
    .output(planItemResource)
    .errors(possibleErrorsOnStudioPlan)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await replacePlanItemFor(studioCaller(context), request)
    }),

  privateStartPlanDraftsAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/plans/{id}/drafts`,
      summary: "Start writing drafts of plan",
      tags: ["Posts"],
    })
    .input(planIdFields.extend({ workspaceId: z.string() }))
    .output(planResource)
    .errors(possibleErrorsOnChangingPlan)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(
      async ({ context, input }) =>
        await socialPostPlanService.startDrafts({
          createdVia: "ui",
          planId: input.id,
          workspaceId: context.workspace.id,
        }),
    ),

  privateGetStatusAPI: authorizedAPI
    .route({
      method: "GET",
      path: `${BASE}/status`,
      summary: "Check what Posts AI can do now",
      tags: ["Posts"],
    })
    .input(getStatusFields.extend({ workspaceId: z.string() }))
    .output(getStatusResource)
    .errors(possibleErrorsOnStudioReading)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(
      async ({ input }) =>
        await socialPostAiStatusService.get(input.workspaceId),
    ),

  privateGetAiChoicesAPI: authorizedAPI
    .route({
      method: "GET",
      path: `${BASE}/choices`,
      summary: "Read which AI each Posts job uses",
      tags: ["Posts"],
    })
    .input(getAiChoicesFields.extend({ workspaceId: z.string() }))
    .output(getAiChoicesResource)
    .errors(possibleErrorsOnFindingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ input }) => await getAiChoicesFor(input.workspaceId)),

  privateUpdateAiChoicesAPI: authorizedAPI
    .route({
      method: "PUT",
      path: `${BASE}/choices`,
      summary: "Choose AI for one Posts job",
      tags: ["Posts"],
    })
    .input(updateAiChoicesFields.extend({ workspaceId: z.string() }))
    .output(updateAiChoicesResource)
    .errors(possibleErrorsOnMutatingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    // Workspace-wide paid provider choice: super admin, like the ElevenLabs
    // and Seedance settings actions.
    .use(
      workspacePermissionMiddleware("superAdmin"),
      (input) => input.workspaceId,
    )
    .handler(async ({ input }) => {
      const { workspaceId, ...choice } = input
      return await updateAiChoicesFor(workspaceId, choice)
    }),

  privateListOccasionsAPI: authorizedAPI
    .route({
      method: "GET",
      path: `${BASE}/occasions`,
      summary: "List occasions AI writes posts about",
      tags: ["Posts"],
    })
    .input(listOccasionsFields.extend({ workspaceId: z.string() }))
    .output(listOccasionsResource)
    .errors(possibleErrorsOnFindingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context }) => await listOccasionsFor(context.workspace)),

  privateSaveOccasionAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/occasions`,
      summary: "Add or change own date",
      tags: ["Posts"],
    })
    .input(saveOccasionFields.extend({ workspaceId: z.string() }))
    .output(ownDateResource)
    .errors(possibleErrorsOnSavingOccasion)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ input }) => {
      const { workspaceId, ...date } = input
      return await saveOccasionFor(workspaceId, date)
    }),

  privateDeleteOccasionAPI: authorizedAPI
    .route({
      method: "DELETE",
      path: `${BASE}/occasions/{id}`,
      summary: "Delete own date",
      tags: ["Posts"],
    })
    .input(deleteOccasionFields.extend({ workspaceId: z.string() }))
    .output(deleteOccasionResource)
    .errors(possibleErrorsOnMutatingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ input }) => {
      const { workspaceId, ...date } = input
      return await deleteOccasionFor(workspaceId, date)
    }),

  privateCreateMediaAPI: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/social-posts/ai/media",
      summary: "Create AI image or video for post",
      tags: ["Posts"],
    })
    .input(createMediaRequest.and(z.object({ workspaceId: z.string() })))
    .output(createMediaResource)
    .errors(possibleErrorsOnCreatingMedia)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ context, input }) => {
      const { workspaceId: _workspaceId, ...request } = input
      return await createMedia({
        actorId: context.user.id,
        caller: `user:${context.user.id}`,
        request,
        workspace: context.workspace,
      })
    }),

  privateGetMediaAPI: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/social-posts/ai/media/{id}",
      summary: "Read AI media job",
      tags: ["Posts"],
    })
    .input(mediaJobIdFields.extend({ workspaceId: z.string() }))
    .output(mediaJobResource)
    .errors(possibleErrorsOnFindingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(
      async ({ input }) =>
        await aiMediaJobService.get({
          id: input.id,
          workspaceId: input.workspaceId,
        }),
    ),

  privateCancelMediaAPI: authorizedAPI
    .route({
      method: "POST",
      path: AI_MEDIA_CANCEL_POST_PATH,
      summary: "Cancel AI media job",
      tags: ["Posts"],
    })
    .input(mediaJobIdFields.extend({ workspaceId: z.string() }))
    .output(mediaJobResource)
    .errors(possibleErrorsOnMutatingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(
      async ({ input }) =>
        await aiMediaJobService.cancel({
          id: input.id,
          workspaceId: input.workspaceId,
        }),
    ),

  privateGetPageProfileAPI: authorizedAPI
    .route({
      method: "GET",
      path: `${BASE}/page-profile`,
      summary: "Read what AI understands about page",
      tags: ["Posts"],
    })
    .input(getPageProfileFields.extend({ workspaceId: z.string() }))
    .output(pageProfileResource)
    .errors(possibleErrorsOnFindingResource)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ input }) => {
      const { workspaceId, ...request } = input
      return await getPageProfileFor(workspaceId, request)
    }),

  privateUpdatePageProfileAPI: authorizedAPI
    .route({
      method: "PATCH",
      path: `${BASE}/page-profile`,
      summary: "Correct what AI understands about page",
      tags: ["Posts"],
    })
    .input(
      updatePageProfileFields
        .extend({ workspaceId: z.string() })
        .superRefine(checkUpdatePageProfileRequest),
    )
    .output(pageProfileResource)
    .errors(possibleErrorsOnUpdatingPageProfile)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ input }) => {
      const { workspaceId, ...request } = input
      return await updatePageProfileFor(workspaceId, request)
    }),

  privateRebuildPageProfileAPI: authorizedAPI
    .route({
      method: "POST",
      path: `${BASE}/page-profile/rebuild`,
      successStatus: 202,
      summary: "Read page again",
      tags: ["Posts"],
    })
    .input(rebuildPageProfileFields.extend({ workspaceId: z.string() }))
    .output(rebuildPageProfileResource)
    .errors(possibleErrorsOnRebuildingPageProfile)
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("broadcast"),
      (input) => input.workspaceId,
    )
    .handler(async ({ input }) => {
      const { workspaceId, ...request } = input
      return await rebuildPageProfileFor(workspaceId, request)
    }),
}
