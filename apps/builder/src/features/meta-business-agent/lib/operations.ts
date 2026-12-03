import {
  type Audience,
  type BehaviourPatch,
  type BusinessInfoPatch,
  type CertificateInput,
  type ConnectorCredentialsInput,
  type ConnectorLogsInput,
  type CreateConnectorInput,
  type CreateFileUploadInput,
  type FaqInput,
  type FaqPatch,
  type InstructionInput,
  type InstructionPatch,
  type ListNoReplyChatsInput,
  type ListTestStepsInput,
  type MetaBusinessAgentRequest,
  metaBusinessAgentService,
  type TestNumberInput,
  type ToolInput,
  type ToolPatch,
  type ToolTestInput,
  type UpdateBudgetInput,
  type UpdateConnectorInput,
  type WebsiteInput,
} from "@chatbotx.io/business"
import { validationException } from "@chatbotx.io/business/errors"
import {
  enqueueMetaClearInferredOwnerLabels,
  enqueueTemporaryFileDelivery,
} from "@chatbotx.io/worker-config"
import { assertApiNotRateLimited } from "@/lib/rate-limit/api-rate-limit"
import type { AddTestNumberRequest } from "../schema/audience"
import { createMetaBusinessAgentGateway } from "./gateway"

// The operations behind both the public API and the builder's session API:
// they only bind the provider gateway to the business service. Authorization
// (a token scope, or a super admin member) stays with the caller.

type InboxRef = { workspaceId: string; inboxId: string }

/** Meta allows 500 test messages a day per number; this stays well below it. */
const TEST_MESSAGE_LIMIT = 60
const TEST_MESSAGE_WINDOW_SECONDS = 3600

/** Tool test runs reach a customer's service and cost a Meta call: 20 a minute per inbox. */
const TOOL_RUN_LIMIT = 20
const TOOL_RUN_WINDOW_SECONDS = 60

/**
 * Only an audience or test-list change schedules the background clear of
 * inferred owner labels, so the port is the same for every call and unused by
 * the rest.
 */
const requestFor = (ref: InboxRef): MetaBusinessAgentRequest => ({
  workspaceId: ref.workspaceId,
  inboxId: ref.inboxId,
  gateway: createMetaBusinessAgentGateway({ workspaceId: ref.workspaceId }),
  scheduleInferredOwnerLabelClear: enqueueMetaClearInferredOwnerLabels,
})

/** Like the test chat budget: spent once the inbox is known to be the workspace's, before Meta is called. */
const runToolTest = (
  ref: InboxRef,
  connectorId: string,
  toolId: string,
  input: ToolTestInput,
  resHeaders: Headers | undefined,
) =>
  metaBusinessAgentService.runToolTest(
    requestFor(ref),
    connectorId,
    toolId,
    input,
    () =>
      assertApiNotRateLimited({
        scope: "meta-business-agent-tool-run",
        key: `${ref.workspaceId}:${ref.inboxId}`,
        limit: TOOL_RUN_LIMIT,
        windowSeconds: TOOL_RUN_WINDOW_SECONDS,
        resHeaders,
      }),
  )

const toTestNumberInput = ({
  phoneNumber,
  bsuid,
}: AddTestNumberRequest): TestNumberInput => {
  if (phoneNumber !== undefined) {
    return { phoneNumber }
  }
  if (bsuid !== undefined) {
    return { bsuid }
  }
  throw validationException("phoneNumber", "Send a phone number or a BSUID")
}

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
  enable: (ref: InboxRef, audience?: Audience) =>
    metaBusinessAgentService.enable({ ...requestFor(ref), audience }),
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

  getSetupSummary: (ref: InboxRef) =>
    metaBusinessAgentService.getSetupSummary(requestFor(ref)),
  listNoReplyChats: (ref: InboxRef, input: ListNoReplyChatsInput) =>
    metaBusinessAgentService.listNoReplyChats(requestFor(ref), input),

  getAudience: (ref: InboxRef) =>
    metaBusinessAgentService.getAudience(requestFor(ref)),
  updateAudience: (ref: InboxRef, audience: Audience) =>
    metaBusinessAgentService.updateAudience(requestFor(ref), audience),
  addTestNumber: (ref: InboxRef, identity: AddTestNumberRequest) =>
    metaBusinessAgentService.addTestNumber(
      requestFor(ref),
      toTestNumberInput(identity),
    ),
  removeTestNumber: (ref: InboxRef, testNumberId: string) =>
    metaBusinessAgentService.removeTestNumber(requestFor(ref), testNumberId),

  getBehaviour: (ref: InboxRef) =>
    metaBusinessAgentService.getBehaviour(requestFor(ref)),
  updateBehaviour: (ref: InboxRef, patch: BehaviourPatch) =>
    metaBusinessAgentService.updateBehaviour(requestFor(ref), patch),

  listWebsites: (ref: InboxRef) =>
    metaBusinessAgentService.listWebsites(requestFor(ref)),
  addWebsite: (ref: InboxRef, input: WebsiteInput) =>
    metaBusinessAgentService.addWebsite(requestFor(ref), input),
  updateWebsite: (ref: InboxRef, websiteId: string, input: WebsiteInput) =>
    metaBusinessAgentService.updateWebsite(requestFor(ref), websiteId, input),
  removeWebsite: (ref: InboxRef, websiteId: string) =>
    metaBusinessAgentService.removeWebsite(requestFor(ref), websiteId),

  listFiles: (ref: InboxRef) =>
    metaBusinessAgentService.listFiles(requestFor(ref)),
  createFileUpload: (ref: InboxRef, input: CreateFileUploadInput) =>
    metaBusinessAgentService.createFileUpload(requestFor(ref), input),
  completeFileUpload: (ref: InboxRef, uploadId: string) =>
    metaBusinessAgentService.completeFileUpload(
      requestFor(ref),
      uploadId,
      enqueueTemporaryFileDelivery,
    ),
  getFileUpload: (ref: InboxRef, uploadId: string) =>
    metaBusinessAgentService.getFileUpload(requestFor(ref), uploadId),
  checkFileUpload: (ref: InboxRef, uploadId: string) =>
    metaBusinessAgentService.checkFileUpload(requestFor(ref), uploadId),
  dismissFileUpload: (ref: InboxRef, uploadId: string) =>
    metaBusinessAgentService.dismissFileUpload(requestFor(ref), uploadId),
  removeFile: (ref: InboxRef, fileId: string) =>
    metaBusinessAgentService.removeFile(requestFor(ref), fileId),

  listConnectors: (ref: InboxRef) =>
    metaBusinessAgentService.listConnectors(requestFor(ref)),
  getConnector: (ref: InboxRef, connectorId: string) =>
    metaBusinessAgentService.getConnector(requestFor(ref), connectorId),
  createConnector: (ref: InboxRef, input: CreateConnectorInput) =>
    metaBusinessAgentService.createConnector(requestFor(ref), input),
  updateConnector: (
    ref: InboxRef,
    connectorId: string,
    patch: UpdateConnectorInput,
  ) =>
    metaBusinessAgentService.updateConnector(
      requestFor(ref),
      connectorId,
      patch,
    ),
  removeConnector: (ref: InboxRef, connectorId: string) =>
    metaBusinessAgentService.removeConnector(requestFor(ref), connectorId),
  setConnectorCredentials: (
    ref: InboxRef,
    connectorId: string,
    credentials: ConnectorCredentialsInput,
  ) =>
    metaBusinessAgentService.setConnectorCredentials(
      requestFor(ref),
      connectorId,
      credentials,
    ),
  setConnectorCertificate: (
    ref: InboxRef,
    connectorId: string,
    input: CertificateInput,
  ) =>
    metaBusinessAgentService.setConnectorCertificate(
      requestFor(ref),
      connectorId,
      input,
    ),
  refreshConnectorTools: (ref: InboxRef, connectorId: string) =>
    metaBusinessAgentService.refreshConnectorTools(
      requestFor(ref),
      connectorId,
    ),
  getConnectorLogs: (
    ref: InboxRef,
    connectorId: string,
    input: ConnectorLogsInput,
  ) =>
    metaBusinessAgentService.getConnectorLogs(
      requestFor(ref),
      connectorId,
      input,
    ),

  listTools: (ref: InboxRef, connectorId: string) =>
    metaBusinessAgentService.listTools(requestFor(ref), connectorId),
  getTool: (ref: InboxRef, connectorId: string, toolId: string) =>
    metaBusinessAgentService.getTool(requestFor(ref), connectorId, toolId),
  createTool: (ref: InboxRef, connectorId: string, input: ToolInput) =>
    metaBusinessAgentService.createTool(requestFor(ref), connectorId, input),
  updateTool: (
    ref: InboxRef,
    connectorId: string,
    toolId: string,
    patch: ToolPatch,
  ) =>
    metaBusinessAgentService.updateTool(
      requestFor(ref),
      connectorId,
      toolId,
      patch,
    ),
  removeTool: (ref: InboxRef, connectorId: string, toolId: string) =>
    metaBusinessAgentService.removeTool(requestFor(ref), connectorId, toolId),
  runToolTest,

  listTestSteps: (
    ref: InboxRef,
    conversationId: string,
    page: Omit<ListTestStepsInput, "conversationId">,
  ) =>
    metaBusinessAgentService.listTestSteps(requestFor(ref), {
      conversationId,
      ...page,
    }),

  getBudget: (ref: InboxRef) =>
    metaBusinessAgentService.getBudget(requestFor(ref)),
  updateBudget: (ref: InboxRef, input: UpdateBudgetInput) =>
    metaBusinessAgentService.updateBudget(requestFor(ref), input),

  getStoreConnection: (ref: InboxRef) =>
    metaBusinessAgentService.getStoreConnection(requestFor(ref)),
  connectStore: (ref: InboxRef) =>
    metaBusinessAgentService.connectStore(requestFor(ref)),
  disconnectStore: (ref: InboxRef) =>
    metaBusinessAgentService.disconnectStore(requestFor(ref)),
}
