import { onError } from "@orpc/server"
import { RPCHandler } from "@orpc/server/fetch"
import { BatchHandlerPlugin } from "@orpc/server/plugins"
import { logUnexpectedOrpcErrorCallback } from "@/lib/orpc/handlers"
import { router } from "@/routers"
import "../../../polyfill"
import "@/lib/feeds/register-feed-fetcher"
import "@/lib/media/register-media-url-importer"
import "@/features/integration-tiktok-personal/lib/register-tiktok-proxy-tester"
import "@/features/integration-zalo-personal/lib/register-zalo-proxy-tester"

const rpcHandler = new RPCHandler(router, {
  interceptors: [onError(logUnexpectedOrpcErrorCallback("RPC handler"))],
  plugins: [new BatchHandlerPlugin()],
})

async function handleRequest(request: Request) {
  const { response } = await rpcHandler.handle(request, {
    prefix: "/rpc",
    context: { headers: request.headers, url: request.url },
  })

  return response ?? new Response("Not found", { status: 404 })
}

export const HEAD = handleRequest
export const GET = handleRequest
export const POST = handleRequest
export const PUT = handleRequest
export const PATCH = handleRequest
export const DELETE = handleRequest
