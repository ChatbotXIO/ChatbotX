import { z } from "zod"
import {
  possibleErrorsOnMetaBusinessAgentRead,
  possibleErrorsOnMetaBusinessAgentWrite,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { metaBusinessAgentOperations as operations } from "../lib/operations"
import { setRetryAfterOnError } from "../lib/set-retry-after"
import { inboxIdShape, metaBusinessAgentInboxRequest } from "../schema/agent"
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
import { BASE, refFrom, tags } from "./public-base"

// The agent runs on a connected channel number, and what it knows and how it
// behaves is workspace integration data, so every public procedure sits under
// the `integrations` scope. A DELETE stays allowed on a trial-expired
// workspace (AGENTS.md invariant 14). Declared in each router module so the
// auth-surface guard sees the authenticated base it builds on.
const api =
  workspaceTokenAuthAPIForScope("integrations").use(setRetryAfterOnError)

export const metaBusinessAgentKnowledgePublicRouter = {
  getBusinessInfo: api
    .route({
      method: "GET",
      path: `${BASE}/business-info`,
      summary: "Get Meta AI agent business info",
      description:
        "Returns the business details Meta's AI agent answers customers from: description, opening hours, address, email, payment methods, delivery and shipping, return policy and how to order. A field the business never filled in is `null`. Needs an agent set up for the number (`metaBusinessAgent.setup`).",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(businessInfoResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(({ context, input }) =>
      operations.getBusinessInfo(refFrom(context, input)),
    ),

  updateBusinessInfo: api
    .route({
      method: "PATCH",
      path: `${BASE}/business-info`,
      summary: "Update Meta AI agent business info",
      description:
        'Changes only the business info fields you send and keeps the others, e.g. `{"openingHours": "Mon-Fri 9-17"}`. Send `null` to clear a field. Send at least one field. This changes what the live agent tells customers.',
      tags,
    })
    .input(
      z
        .object({ ...inboxIdShape, ...businessInfoPatchShape })
        .refine(hasBusinessInfoChange, {
          message: CHANGE_REQUIRED_MESSAGE,
        }),
    )
    .output(businessInfoResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(({ context, input }) => {
      const { inboxId, ...patch } = input
      return operations.updateBusinessInfo(refFrom(context, { inboxId }), patch)
    }),

  listFaqs: api
    .route({
      method: "GET",
      path: `${BASE}/faqs`,
      summary: "List Meta AI agent FAQs",
      description:
        "Lists the question and answer pairs Meta's AI agent uses for a number. Each has an `id` for `metaBusinessAgent.updateFaq` and `metaBusinessAgent.deleteFaq`.",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(listFaqsResponse)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(async ({ context, input }) => ({
      faqs: await operations.listFaqs(refFrom(context, input)),
    })),

  createFaq: api
    .route({
      method: "POST",
      path: `${BASE}/faqs`,
      summary: "Create Meta AI agent FAQ",
      description:
        "Adds a question and answer pair the agent can use. If Meta does not confirm the result (a timeout), the existing list is checked and a matching FAQ is returned instead of creating a second one.",
      tags,
      successStatus: 201,
    })
    .input(z.object({ ...inboxIdShape, ...createFaqShape }))
    .output(faqResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(({ context, input }) => {
      const { inboxId, ...faq } = input
      return operations.createFaq(refFrom(context, { inboxId }), faq)
    }),

  updateFaq: api
    .route({
      method: "PATCH",
      path: `${BASE}/faqs/{faqId}`,
      summary: "Update Meta AI agent FAQ",
      description:
        "Changes the question, the answer or both and keeps the rest. Meta may give the FAQ a new `id` when it changes: use the `id` in the response from now on.",
      tags,
    })
    .input(
      z
        .object({ ...inboxIdShape, ...faqIdShape, ...updateFaqShape })
        .refine(hasFaqChange, { message: CHANGE_REQUIRED_MESSAGE }),
    )
    .output(faqResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(({ context, input }) => {
      const { inboxId, faqId, ...patch } = input
      return operations.updateFaq(refFrom(context, { inboxId }), faqId, patch)
    }),

  deleteFaq: api
    .route({
      method: "DELETE",
      path: `${BASE}/faqs/{faqId}`,
      summary: "Delete Meta AI agent FAQ",
      description:
        "Removes a FAQ so the agent stops using it. Deleting a FAQ that is already gone succeeds.",
      tags,
      successStatus: 204,
    })
    .input(z.object({ ...inboxIdShape, ...faqIdShape }))
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(async ({ context, input }) => {
      await operations.deleteFaq(refFrom(context, input), input.faqId)
    }),

  listInstructions: api
    .route({
      method: "GET",
      path: `${BASE}/instructions`,
      summary: "List Meta AI agent instructions",
      description:
        "Lists the instructions (Meta calls them skills) that tell the agent how to handle a kind of request. `reviewStatus` is `inReview` or `blocked` while Meta has not approved one; those are not used yet.",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(listInstructionsResponse)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(async ({ context, input }) => ({
      instructions: await operations.listInstructions(refFrom(context, input)),
    })),

  createInstruction: api
    .route({
      method: "POST",
      path: `${BASE}/instructions`,
      summary: "Create Meta AI agent instruction",
      description:
        "Adds an instruction: a `name`, `whenToUse` (when the agent should apply it) and the `instructions` themselves. The name is stored as a readable slug and the response returns the stored name. Meta may review it before the agent uses it (`reviewStatus`).",
      tags,
      successStatus: 201,
    })
    .input(z.object({ ...inboxIdShape, ...createInstructionShape }))
    .output(instructionResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(({ context, input }) => {
      const { inboxId, ...instruction } = input
      return operations.createInstruction(
        refFrom(context, { inboxId }),
        instruction,
      )
    }),

  updateInstruction: api
    .route({
      method: "PATCH",
      path: `${BASE}/instructions/{instructionId}`,
      summary: "Update Meta AI agent instruction",
      description:
        "Changes the name, when to use it, the instructions or any of them and keeps the rest. Meta may give it a new `id` when it changes: use the `id` in the response from now on.",
      tags,
    })
    .input(
      z
        .object({
          ...inboxIdShape,
          ...instructionIdShape,
          ...updateInstructionShape,
        })
        .refine(hasInstructionChange, { message: CHANGE_REQUIRED_MESSAGE }),
    )
    .output(instructionResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(({ context, input }) => {
      const { inboxId, instructionId, ...patch } = input
      return operations.updateInstruction(
        refFrom(context, { inboxId }),
        instructionId,
        patch,
      )
    }),

  deleteInstruction: api
    .route({
      method: "DELETE",
      path: `${BASE}/instructions/{instructionId}`,
      summary: "Delete Meta AI agent instruction",
      description:
        "Removes an instruction so the agent stops using it. Deleting one that is already gone succeeds.",
      tags,
      successStatus: 204,
    })
    .input(z.object({ ...inboxIdShape, ...instructionIdShape }))
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(async ({ context, input }) => {
      await operations.deleteInstruction(
        refFrom(context, input),
        input.instructionId,
      )
    }),
}
