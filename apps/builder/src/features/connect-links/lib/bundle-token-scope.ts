import type {
  IntegrationType,
  WorkspaceApiTokenScope,
} from "@chatbotx.io/database/partials"
import { integrationTypes } from "@chatbotx.io/database/partials"
import {
  assertTokenScopeForProvider,
  tokenScopeAllowsProvider,
} from "@/features/connections/lib/connection-scope"

/** A link is usable only by a token authorized for every one of its channels. */
export const assertTokenScopeForProviders = (
  scopes: WorkspaceApiTokenScope[] | null | undefined,
  providers: readonly IntegrationType[],
): void => {
  for (const provider of providers) {
    assertTokenScopeForProvider(scopes, provider)
  }
}

/**
 * The providers a token may touch, for a SQL filter; `undefined` when the
 * token is unrestricted and no filter is needed.
 */
export const providersAllowedByScopes = (
  scopes: WorkspaceApiTokenScope[] | null | undefined,
): IntegrationType[] | undefined =>
  scopes === null || scopes === undefined
    ? undefined
    : integrationTypes.options.filter((provider) =>
        tokenScopeAllowsProvider(scopes, provider),
      )
