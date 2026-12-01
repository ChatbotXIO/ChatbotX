"use server"

import { verifyMcpOAuthQuery } from "@chatbotx.io/auth/mcp-resource"
import { mcpOAuthService } from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { headers } from "next/headers"
import { resolveMcpHostOrigin } from "@/features/mcp-oauth/lib/mcp-oauth"
import { auth } from "@/lib/auth/auth"
import { getMcpAuthForHost } from "@/lib/auth/auth-instances"
import { logger } from "@/lib/log"
import { authActionClient } from "@/lib/safe-action"
import { resolveRequestTenantId } from "@/lib/tenant/request-tenant"
import { oauthConsentRequest } from "../schema/consent"

const TRAILING_SLASHES = /\/+$/

// Better Auth's consent endpoint finishes by running /oauth2/authorize, which
// rejects calls without a Request ("request not found") and reads the session
// from its headers, so a server-side call must carry one. Passing a Request
// makes Better Auth default to returning a Response, which a server action
// cannot serialize, so ask for the JSON `{ redirect, url }` body instead.
const recordConsent = async (
  accept: boolean,
  oauthQuery: string,
  tenantId: string,
) => {
  const requestHeaders = new Headers(await headers())
  requestHeaders.set("accept", "application/json")
  // On a reseller domain consent runs on that domain's instance so the final
  // /oauth2/authorize issues a code for its issuer and resource.
  const instance =
    (await getMcpAuthForHost(await resolveMcpHostOrigin(), tenantId)) ?? auth
  const { baseURL } = await instance.$context
  return await instance.api.oauth2Consent({
    asResponse: false,
    body: { accept, oauth_query: oauthQuery },
    headers: requestHeaders,
    request: new Request(
      `${baseURL.replace(TRAILING_SLASHES, "")}/oauth2/consent`,
      {
        headers: requestHeaders,
        method: "POST",
      },
    ),
  })
}

export const submitOAuthConsentAction = authActionClient
  .inputSchema(oauthConsentRequest)
  .action(async ({ ctx, parsedInput }) => {
    const hostTenantId = await resolveRequestTenantId()
    if (!parsedInput.accept) {
      return await recordConsent(false, parsedInput.oauthQuery, hostTenantId)
    }

    const verified = await verifyMcpOAuthQuery(parsedInput.oauthQuery)
    if (!verified) {
      throw new ChatbotXException(
        "OAuth consent request is invalid or expired",
        "forbidden",
        403,
      )
    }
    const binding = {
      clientId: verified.clientId,
      user: ctx.user,
      workspaceId: parsedInput.workspaceId,
      hostTenantId,
    }

    // Check the pick before approving so a refused workspace never leaves a
    // consent behind.
    await mcpOAuthService.assertAuthorizableWorkspace(binding)
    const result = await recordConsent(
      true,
      parsedInput.oauthQuery,
      hostTenantId,
    )
    // Bind before the redirect reaches the client. Better Auth reuses a stored
    // consent without showing this page again, so an unbound one must not
    // survive a failed bind: revoke it and let the next attempt re-prompt.
    // Better Auth keeps one consent row per user and client, so the one just
    // recorded replaced any earlier grant; revoking removes that grant's
    // tokens too, which forces the client to authorize again.
    try {
      await mcpOAuthService.bindConsentWorkspace(binding)
    } catch (error) {
      logger.error(
        { err: error, clientId: binding.clientId, userId: ctx.user.id },
        "Failed to bind MCP OAuth consent to workspace; revoking consent",
      )
      await mcpOAuthService.revokeGrant({
        userId: ctx.user.id,
        clientId: binding.clientId,
      })
      throw error
    }
    return result
  })
