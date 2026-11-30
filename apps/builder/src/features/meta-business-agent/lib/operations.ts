import {
  type BusinessInfoPatch,
  type FaqInput,
  type FaqPatch,
  type InstructionInput,
  type InstructionPatch,
  type MetaBusinessAgentRequest,
  metaBusinessAgentService,
} from "@chatbotx.io/business"
import { assertApiNotRateLimited } from "@/lib/rate-limit/api-rate-limit"
import { createMetaBusinessAgentGateway } from "./gateway"

// The operations behind both the public API and the builder's session API:
// they only bind the provider gateway to the business service. Authorization
// (a token scope, or a super admin member) stays with the caller.

type InboxRef = { workspaceId: string; inboxId: string }

/** Meta allows 500 test messages a day per number; this stays well below it. */
const TEST_MESSAGE_LIMIT = 60
const TEST_MESSAGE_WINDOW_SECONDS = 3600

const requestFor = (ref: InboxRef): MetaBusinessAgentRequest => ({
  workspaceId: ref.workspaceId,
  inboxId: ref.inboxId,
  gateway: createMetaBusinessAgentGateway({ workspaceId: ref.workspaceId }),
})

type SendTestMessageInput = { message: string; conversationId?: string }

/**
 * The budget is per inbox of the workspace and is spent only after the service
 * has confirmed the inbox belongs to the workspace on a supported channel, so a
 * made-up id is a 404 and never creates a limiter key. It is checked before any
 * Meta call.
 */
const sendTestMessage = (
  ref: InboxRef,
  input: SendTestMessageInput,
  resHeaders: Headers | undefined,
) =>
  metaBusinessAgentService.sendTestMessage(
    { ...requestFor(ref), ...input },
    () =>
      assertApiNotRateLimited({
        scope: "meta-business-agent-test",
        key: `${ref.workspaceId}:${ref.inboxId}`,
        limit: TEST_MESSAGE_LIMIT,
        windowSeconds: TEST_MESSAGE_WINDOW_SECONDS,
        resHeaders,
      }),
  )

export const metaBusinessAgentOperations = {
  get: (ref: InboxRef) => metaBusinessAgentService.getOverview(requestFor(ref)),
  setup: (ref: InboxRef) => metaBusinessAgentService.setup(requestFor(ref)),
  enable: (ref: InboxRef) => metaBusinessAgentService.enable(requestFor(ref)),
  disable: (ref: InboxRef) => metaBusinessAgentService.disable(requestFor(ref)),
  sendTestMessage,

  getBusinessInfo: (ref: InboxRef) =>
    metaBusinessAgentService.getBusinessInfo(requestFor(ref)),
  updateBusinessInfo: (ref: InboxRef, patch: BusinessInfoPatch) =>
    metaBusinessAgentService.updateBusinessInfo(requestFor(ref), patch),

  listFaqs: (ref: InboxRef) =>
    metaBusinessAgentService.listFaqs(requestFor(ref)),
  createFaq: (ref: InboxRef, input: FaqInput) =>
    metaBusinessAgentService.createFaq(requestFor(ref), input),
  updateFaq: (ref: InboxRef, faqId: string, patch: FaqPatch) =>
    metaBusinessAgentService.updateFaq(requestFor(ref), faqId, patch),
  deleteFaq: (ref: InboxRef, faqId: string) =>
    metaBusinessAgentService.deleteFaq(requestFor(ref), faqId),

  listInstructions: (ref: InboxRef) =>
    metaBusinessAgentService.listInstructions(requestFor(ref)),
  createInstruction: (ref: InboxRef, input: InstructionInput) =>
    metaBusinessAgentService.createInstruction(requestFor(ref), input),
  updateInstruction: (
    ref: InboxRef,
    instructionId: string,
    patch: InstructionPatch,
  ) =>
    metaBusinessAgentService.updateInstruction(
      requestFor(ref),
      instructionId,
      patch,
    ),
  deleteInstruction: (ref: InboxRef, instructionId: string) =>
    metaBusinessAgentService.deleteInstruction(requestFor(ref), instructionId),

  getStoreConnection: (ref: InboxRef) =>
    metaBusinessAgentService.getStoreConnection(requestFor(ref)),
  connectStore: (ref: InboxRef) =>
    metaBusinessAgentService.connectStore(requestFor(ref)),
  disconnectStore: (ref: InboxRef) =>
    metaBusinessAgentService.disconnectStore(requestFor(ref)),
}
