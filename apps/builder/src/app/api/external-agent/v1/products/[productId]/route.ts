import {
  getProductOperation,
  handleExternalAgentRequest,
} from "@/features/external-agent/lib/handle-external-agent-request"

type RouteContext = { params: Promise<{ productId: string }> }

export const GET = async (request: Request, context: RouteContext) => {
  const { productId } = await context.params
  return await handleExternalAgentRequest({
    request,
    operation: getProductOperation(productId),
  })
}
