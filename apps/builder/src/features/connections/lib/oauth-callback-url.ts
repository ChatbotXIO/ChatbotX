import "server-only"

import type { IntegrationType } from "@chatbotx.io/database/partials"
import { buildProviderCallbackUrl } from "@/lib/provider-origin"
import { OAUTH_CALLBACK_SLUG } from "./oauth-callback-slug"

/**
 * The OAuth `redirect_uri` of `provider` for the app a credential belongs to.
 * The connect flow and the screens that tell an admin what to register both
 * use it, so the two cannot differ.
 */
export const buildOAuthCallbackUrl = (
  provider: IntegrationType,
  credential: { userId: string | null },
): Promise<string> =>
  buildProviderCallbackUrl(
    credential,
    `/integrations/${OAUTH_CALLBACK_SLUG[provider] ?? provider}/callback`,
  )
