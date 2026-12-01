import { z } from "zod"
import {
  possibleErrorsOnMetaBusinessAgentRead,
  possibleErrorsOnMetaBusinessAgentRollout,
  possibleErrorsOnMetaBusinessAgentStoreConnection,
  possibleErrorsOnMetaBusinessAgentWrite,
} from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import { metaBusinessAgentOperations as operations } from "../lib/operations"
import { setRetryAfterOnError } from "../lib/set-retry-after"
import {
  agentOverviewResource,
  inboxIdShape,
  metaBusinessAgentPrivateInboxRequest,
  workspaceIdShape,
} from "../schema/agent"
import {
  businessInfoPatchShape,
  businessInfoResource,
  CHANGE_REQUIRED_MESSAGE,
  createFaqShape,
  createInstructionShape,
  faqIdShape,
  faqResource,
  hasBusinessInfoChange,
  hasFaqChange,
  hasInstructionChange,
  instructionIdShape,
  instructionResource,
  listFaqsResponse,
  listInstructionsResponse,
  updateFaqShape,
  updateInstructionShape,
} from "../schema/knowledge"
import { storeConnectionResource } from "../schema/store-connection"
import { sendTestMessageShape, testReplyResource } from "../schema/test-message"

// The agent tab's session procedures: the same operations as the public API.
// Every member may read; changing anything is a super admin's action (the
// token-based public API has no member roles: its `full` token is the
// equivalent).
const api = authorizedAPI.use(setRetryAfterOnError)

const BASE = "/workspaces/{workspaceId}/inboxes/{inboxId}/meta-business-agent"
const tags = ["Integrations"]

const inWorkspaceInbox = { ...workspaceIdShape, ...inboxIdShape }

const inWorkspace = (input: { workspaceId: string }) => input.workspaceId
const superAdminOnly = workspacePermissionMiddleware("superAdmin")

export const metaBusinessAgentAPIs = {
  get: api
    .route({
      method: "GET",
      path: BASE,
      summary: "Get a number's Meta AI agent status",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(agentOverviewResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(({ input }) => operations.get(input)),

  setup: api
    .route({
      method: "POST",
      path: `${BASE}/setup`,
      summary: "Set up a number's Meta AI agent",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(agentOverviewResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) => operations.setup(input)),

  getBusinessInfo: api
    .route({
      method: "GET",
      path: `${BASE}/business-info`,
      summary: "Get a number's Meta AI agent business info",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(businessInfoResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(({ input }) => operations.getBusinessInfo(input)),

  updateBusinessInfo: api
    .route({
      method: "PATCH",
      path: `${BASE}/business-info`,
      summary: "Update a number's Meta AI agent business info",
      tags,
    })
    .input(
      z
        .object({ ...inWorkspaceInbox, ...businessInfoPatchShape })
        .refine(hasBusinessInfoChange, {
          message: CHANGE_REQUIRED_MESSAGE,
        }),
    )
    .output(businessInfoResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) => {
      const { workspaceId, inboxId, ...patch } = input
      return operations.updateBusinessInfo({ workspaceId, inboxId }, patch)
    }),

  listFaqs: api
    .route({
      method: "GET",
      path: `${BASE}/faqs`,
      summary: "List a number's Meta AI agent FAQs",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(listFaqsResponse)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(async ({ input }) => ({
      faqs: await operations.listFaqs(input),
    })),

  createFaq: api
    .route({
      method: "POST",
      path: `${BASE}/faqs`,
      summary: "Create a Meta AI agent FAQ",
      tags,
      successStatus: 201,
    })
    .input(z.object({ ...inWorkspaceInbox, ...createFaqShape }))
    .output(faqResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) => {
      const { workspaceId, inboxId, ...faq } = input
      return operations.createFaq({ workspaceId, inboxId }, faq)
    }),

  updateFaq: api
    .route({
      method: "PATCH",
      path: `${BASE}/faqs/{faqId}`,
      summary: "Update a Meta AI agent FAQ",
      tags,
    })
    .input(
      z
        .object({ ...inWorkspaceInbox, ...faqIdShape, ...updateFaqShape })
        .refine(hasFaqChange, { message: CHANGE_REQUIRED_MESSAGE }),
    )
    .output(faqResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) => {
      const { workspaceId, inboxId, faqId, ...patch } = input
      return operations.updateFaq({ workspaceId, inboxId }, faqId, patch)
    }),

  deleteFaq: api
    .route({
      method: "DELETE",
      path: `${BASE}/faqs/{faqId}`,
      summary: "Delete a Meta AI agent FAQ",
      tags,
      successStatus: 204,
    })
    .input(z.object({ ...inWorkspaceInbox, ...faqIdShape }))
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(async ({ input }) => {
      await operations.deleteFaq(input, input.faqId)
    }),

  listInstructions: api
    .route({
      method: "GET",
      path: `${BASE}/instructions`,
      summary: "List a number's Meta AI agent instructions",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(listInstructionsResponse)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(async ({ input }) => ({
      instructions: await operations.listInstructions(input),
    })),

  createInstruction: api
    .route({
      method: "POST",
      path: `${BASE}/instructions`,
      summary: "Create a Meta AI agent instruction",
      tags,
      successStatus: 201,
    })
    .input(z.object({ ...inWorkspaceInbox, ...createInstructionShape }))
    .output(instructionResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) => {
      const { workspaceId, inboxId, ...instruction } = input
      return operations.createInstruction({ workspaceId, inboxId }, instruction)
    }),

  updateInstruction: api
    .route({
      method: "PATCH",
      path: `${BASE}/instructions/{instructionId}`,
      summary: "Update a Meta AI agent instruction",
      tags,
    })
    .input(
      z
        .object({
          ...inWorkspaceInbox,
          ...instructionIdShape,
          ...updateInstructionShape,
        })
        .refine(hasInstructionChange, { message: CHANGE_REQUIRED_MESSAGE }),
    )
    .output(instructionResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) => {
      const { workspaceId, inboxId, instructionId, ...patch } = input
      return operations.updateInstruction(
        { workspaceId, inboxId },
        instructionId,
        patch,
      )
    }),

  deleteInstruction: api
    .route({
      method: "DELETE",
      path: `${BASE}/instructions/{instructionId}`,
      summary: "Delete a Meta AI agent instruction",
      tags,
      successStatus: 204,
    })
    .input(z.object({ ...inWorkspaceInbox, ...instructionIdShape }))
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(async ({ input }) => {
      await operations.deleteInstruction(input, input.instructionId)
    }),

  getStoreConnection: api
    .route({
      method: "GET",
      path: `${BASE}/store-connection`,
      summary: "Get a number's Meta AI agent store connection",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(storeConnectionResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .handler(({ input }) => operations.getStoreConnection(input)),

  connectStore: api
    .route({
      method: "PUT",
      path: `${BASE}/store-connection`,
      summary: "Connect the store to a Meta AI agent",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(storeConnectionResource)
    .errors(possibleErrorsOnMetaBusinessAgentStoreConnection)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) => operations.connectStore(input)),

  disconnectStore: api
    .route({
      method: "DELETE",
      path: `${BASE}/store-connection`,
      summary: "Disconnect the store from a Meta AI agent",
      tags,
      successStatus: 204,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .errors(possibleErrorsOnMetaBusinessAgentStoreConnection)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(async ({ input }) => {
      await operations.disconnectStore(input)
    }),

  sendTestMessage: api
    .route({
      method: "POST",
      path: `${BASE}/test-messages`,
      summary: "Send a test message to a Meta AI agent",
      tags,
    })
    .input(z.object({ ...inWorkspaceInbox, ...sendTestMessageShape }))
    .output(testReplyResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ context, input }) => {
      const { workspaceId, inboxId, ...message } = input
      return operations.sendTestMessage(
        { workspaceId, inboxId },
        message,
        context.resHeaders,
      )
    }),

  enable: api
    .route({
      method: "PUT",
      path: `${BASE}/enabled`,
      summary: "Turn on a number's Meta AI agent",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(agentOverviewResource)
    .errors(possibleErrorsOnMetaBusinessAgentRollout)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) => operations.enable(input)),

  disable: api
    .route({
      method: "DELETE",
      path: `${BASE}/enabled`,
      summary: "Turn off a number's Meta AI agent",
      tags,
    })
    .input(metaBusinessAgentPrivateInboxRequest)
    .output(agentOverviewResource)
    .errors(possibleErrorsOnMetaBusinessAgentRollout)
    .use(workspaceAuthorizedMidddleware, inWorkspace)
    .use(superAdminOnly, inWorkspace)
    .handler(({ input }) => operations.disable(input)),
}
