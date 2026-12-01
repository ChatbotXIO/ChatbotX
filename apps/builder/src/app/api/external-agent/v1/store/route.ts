import {
  getStoreOperation,
  handleExternalAgentRequest,
} from "@/features/external-agent/lib/handle-external-agent-request"

export const GET = (request: Request) =>
  handleExternalAgentRequest({ request, operation: getStoreOperation })
