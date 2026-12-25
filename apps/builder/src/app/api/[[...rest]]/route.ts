import { createOpenAPIHandler } from "@/lib/orpc/handlers"
import { publicRouter } from "@/routers/public"
import "@/polyfill"
import "@/lib/feeds/register-feed-fetcher"
import "@/lib/media/register-media-url-importer"
import "@/features/integration-tiktok-personal/lib/register-tiktok-proxy-tester"
import "@/features/integration-zalo-personal/lib/register-zalo-proxy-tester"

// Runtime boundary intentionally matches the spec boundary: this handler
// only ever serves `publicRouter` (workspace-token / channel-token auth),
// the same router `/api/spec.json` documents. Private, session-authed
// procedures live on the full router and are reachable only via /rpc — a
// procedure absent from publicRouter now 404s here instead of silently
// answering to a session cookie. See __tests__/public-router-boundary.test.ts.
const openAPIHandler = createOpenAPIHandler(publicRouter, {
  title: "Public API",
  logLabel: "OpenAPI handler",
})

async function handleRequest(request: Request) {
  const { response } = await openAPIHandler.handle(request, {
    prefix: "/api",
    context: { headers: request.headers, url: request.url },
  })
  return response ?? new Response("Not found", { status: 404 })
}

export const GET = handleRequest
export const POST = handleRequest
export const PUT = handleRequest
export const PATCH = handleRequest
export const DELETE = handleRequest
