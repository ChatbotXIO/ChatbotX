import { z } from "zod"
import {
  possibleErrorsOnMetaBusinessAgentBudget,
  possibleErrorsOnMetaBusinessAgentFiles,
  possibleErrorsOnMetaBusinessAgentFileUploadRead,
  possibleErrorsOnMetaBusinessAgentRead,
  possibleErrorsOnMetaBusinessAgentRollout,
  possibleErrorsOnMetaBusinessAgentTestNumbers,
  possibleErrorsOnMetaBusinessAgentWrite,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceAuthorizedMidddleware } from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { metaBusinessAgentOperations as operations } from "../lib/operations"
import { setRetryAfterOnError } from "../lib/set-retry-after"
import {
  agentOverviewResource,
  metaBusinessAgentPrivateInboxRequest,
} from "../schema/agent"
import {
  addTestNumberResource,
  addTestNumberShape,
  audienceResource,
  hasOneTestNumberIdentity,
  listNoReplyChatsShape,
  noReplyChatsResource,
  setupSummaryResource,
  TEST_NUMBER_IDENTITY_MESSAGE,
  testNumberIdShape,
  updateAudienceShape,
} from "../schema/audience"
import {
  behaviourResource,
  hasBehaviourChange,
  updateBehaviourShape,
} from "../schema/behaviour"
import {
  budgetResource,
  savedBudgetsResource,
  updateBudgetShape,
} from "../schema/budget"
import { CHANGE_REQUIRED_MESSAGE } from "../schema/knowledge"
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
import {
  listTestStepsShape,
  testConversationIdShape,
  testStepsResource,
} from "../schema/test-steps"
import {
  BASE,
  inWorkspace,
  inWorkspaceInbox,
  ref,
  superAdminOnly,
  tags,
} from "./private-base"

const api = authorizedAPI.use(setRetryAfterOnError)

// Optional-setup session procedures (see `private-base.ts` for the permissions).
export const metaBusinessAgentSetupPrivateRouter = {
  getSetupSummary: api
    .route({
      method: "GET",
      path: `${BASE}/setup-summary`,
      summary: "Get a number's Meta AI agent setup summary",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(setupSummaryResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(({ input }) => operations.getSetupSummary(ref(input))),

  listNoReplyChats: api
    .route({
      method: "GET",
      path: `${BASE}/no-reply-chats`,
      summary: "List a number's Meta AI agent chats with no reply seen",
      tags,
    })
    .input(z.object({ ...inWorkspaceInbox, ...listNoReplyChatsShape }))
    .output(noReplyChatsResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(({ input }) =>
      operations.listNoReplyChats(ref(input), {
        outcome: input.outcome,
        cursor: input.cursor,
        limit: input.limit,
      }),
    ),

  getAudience: api
    .route({
      method: "GET",
      path: `${BASE}/audience`,
      summary: "Get a number's Meta AI agent audience",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(audienceResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(({ input }) => operations.getAudience(ref(input))),

  updateAudience: api
    .route({
      method: "PUT",
      path: `${BASE}/audience`,
      summary: "Update a number's Meta AI agent audience",
      tags,
    })
    .input(z.object({ ...inWorkspaceInbox, ...updateAudienceShape }))
    .output(agentOverviewResource)
    .errors(possibleErrorsOnMetaBusinessAgentRollout)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.updateAudience(ref(input), input.audience),
    ),

  addTestNumber: api
    .route({
      method: "POST",
      path: `${BASE}/test-numbers`,
      summary: "Add a Meta AI agent test number",
      tags,
      successStatus: 201,
    })
    .input(
      z
        .object({ ...inWorkspaceInbox, ...addTestNumberShape })
        .refine(hasOneTestNumberIdentity, {
          message: TEST_NUMBER_IDENTITY_MESSAGE,
        }),
    )
    .output(addTestNumberResource)
    .errors(possibleErrorsOnMetaBusinessAgentTestNumbers)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.addTestNumber(ref(input), {
        phoneNumber: input.phoneNumber,
        bsuid: input.bsuid,
      }),
    ),

  removeTestNumber: api
    .route({
      method: "DELETE",
      path: `${BASE}/test-numbers/{testNumberId}`,
      summary: "Remove a Meta AI agent test number",
      tags,
      successStatus: 204,
    })
    .input(z.object({ ...inWorkspaceInbox, ...testNumberIdShape }))
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(async ({ input }) => {
      await operations.removeTestNumber(ref(input), input.testNumberId)
    }),

  getBehaviour: api
    .route({
      method: "GET",
      path: `${BASE}/behaviour`,
      summary: "Get a number's Meta AI agent behaviour",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(behaviourResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(({ input }) => operations.getBehaviour(ref(input))),

  updateBehaviour: api
    .route({
      method: "PATCH",
      path: `${BASE}/behaviour`,
      summary: "Update a number's Meta AI agent behaviour",
      tags,
    })
    .input(
      z
        .object({ ...inWorkspaceInbox, ...updateBehaviourShape })
        .refine(hasBehaviourChange, { message: CHANGE_REQUIRED_MESSAGE }),
    )
    .output(behaviourResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.updateBehaviour(ref(input), {
        releaseAfterHandoff: input.releaseAfterHandoff,
        handoffMessage: input.handoffMessage,
        followUp: input.followUp,
        neverSayPhrases: input.neverSayPhrases,
      }),
    ),

  listWebsites: api
    .route({
      method: "GET",
      path: `${BASE}/websites`,
      summary: "List a number's Meta AI agent websites",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(listWebsitesResponse)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(async ({ input }) => ({
      websites: await operations.listWebsites(ref(input)),
    })),

  addWebsite: api
    .route({
      method: "POST",
      path: `${BASE}/websites`,
      summary: "Add a Meta AI agent website",
      tags,
      successStatus: 201,
    })
    .input(websiteInput(inWorkspaceInbox))
    .output(websiteResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) => {
      const { workspaceId, inboxId, ...website } = input
      return operations.addWebsite({ workspaceId, inboxId }, website)
    }),

  updateWebsite: api
    .route({
      method: "PUT",
      path: `${BASE}/websites/{websiteId}`,
      summary: "Update a Meta AI agent website",
      tags,
    })
    .input(websiteInput({ ...inWorkspaceInbox, ...websiteIdShape }))
    .output(websiteResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) => {
      const { workspaceId, inboxId, websiteId, ...website } = input
      return operations.updateWebsite(
        { workspaceId, inboxId },
        websiteId,
        website,
      )
    }),

  removeWebsite: api
    .route({
      method: "DELETE",
      path: `${BASE}/websites/{websiteId}`,
      summary: "Remove a Meta AI agent website",
      tags,
      successStatus: 204,
    })
    .input(z.object({ ...inWorkspaceInbox, ...websiteIdShape }))
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(async ({ input }) => {
      await operations.removeWebsite(ref(input), input.websiteId)
    }),

  listFiles: api
    .route({
      method: "GET",
      path: `${BASE}/files`,
      summary: "List a number's Meta AI agent files",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(listFilesResponse)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(async ({ input }) => ({
      files: await operations.listFiles(ref(input)),
    })),

  createFileUpload: api
    .route({
      method: "POST",
      path: `${BASE}/files/uploads`,
      summary: "Create a Meta AI agent file upload",
      tags,
      successStatus: 201,
    })
    .input(z.object({ ...inWorkspaceInbox, ...createFileUploadShape }))
    .output(createdFileUploadResource)
    .errors(possibleErrorsOnMetaBusinessAgentFiles)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ context, input }) =>
      operations.createFileUpload(ref(input), {
        fileName: input.fileName,
        sizeBytes: input.sizeBytes,
        createdByUserId: context.user.id,
      }),
    ),

  completeFileUpload: api
    .route({
      method: "POST",
      path: `${BASE}/files/uploads/{uploadId}/complete`,
      summary: "Complete a Meta AI agent file upload",
      tags,
      successStatus: 202,
    })
    .input(z.object({ ...inWorkspaceInbox, ...uploadIdShape }))
    .output(fileUploadStateResource)
    .errors(possibleErrorsOnMetaBusinessAgentFiles)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.completeFileUpload(ref(input), input.uploadId),
    ),

  getFileUpload: api
    .route({
      method: "GET",
      path: `${BASE}/files/uploads/{uploadId}`,
      summary: "Get a Meta AI agent file upload",
      tags,
    })
    .input(z.object({ ...inWorkspaceInbox, ...uploadIdShape }))
    .output(fileUploadStateResource)
    .errors(possibleErrorsOnMetaBusinessAgentFileUploadRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(({ input }) =>
      operations.getFileUpload(ref(input), input.uploadId),
    ),

  checkFileUpload: api
    .route({
      method: "POST",
      path: `${BASE}/files/uploads/{uploadId}/check`,
      summary: "Check a Meta AI agent file upload",
      tags,
    })
    .input(z.object({ ...inWorkspaceInbox, ...uploadIdShape }))
    .output(fileUploadStateResource)
    .errors(possibleErrorsOnMetaBusinessAgentFiles)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.checkFileUpload(ref(input), input.uploadId),
    ),

  dismissFileUpload: api
    .route({
      method: "DELETE",
      path: `${BASE}/files/uploads/{uploadId}`,
      summary: "Dismiss a failed Meta AI agent file upload",
      tags,
      successStatus: 204,
    })
    .input(z.object({ ...inWorkspaceInbox, ...uploadIdShape }))
    .errors(possibleErrorsOnMetaBusinessAgentFiles)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(async ({ input }) => {
      await operations.dismissFileUpload(ref(input), input.uploadId)
    }),

  removeFile: api
    .route({
      method: "DELETE",
      path: `${BASE}/files/{fileId}`,
      summary: "Remove a Meta AI agent file",
      tags,
      successStatus: 204,
    })
    .input(z.object({ ...inWorkspaceInbox, ...fileIdShape }))
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(async ({ input }) => {
      await operations.removeFile(ref(input), input.fileId)
    }),

  listTestSteps: api
    .route({
      method: "GET",
      path: `${BASE}/test-messages/{conversationId}/steps`,
      summary: "List a Meta AI agent test chat's steps",
      tags,
    })
    .input(
      z.object({
        ...inWorkspaceInbox,
        ...testConversationIdShape,
        ...listTestStepsShape,
      }),
    )
    .output(testStepsResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.listTestSteps(ref(input), input.conversationId, {
        cursor: input.cursor,
        limit: input.limit,
      }),
    ),

  getBudget: api
    .route({
      method: "GET",
      path: `${BASE}/budget`,
      summary: "Get a number's Meta AI agent budget",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(budgetResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(({ input }) => operations.getBudget(ref(input))),

  updateBudget: api
    .route({
      method: "PUT",
      path: `${BASE}/budget`,
      summary: "Update a number's Meta AI agent budget",
      tags,
    })
    .input(z.object({ ...inWorkspaceInbox, ...updateBudgetShape }))
    .output(savedBudgetsResource)
    .errors(possibleErrorsOnMetaBusinessAgentBudget)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) =>
      operations.updateBudget(ref(input), {
        expectedVersion: input.expectedVersion,
        budgets: input.budgets,
      }),
    ),
}
