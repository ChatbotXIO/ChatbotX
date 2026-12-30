import {
  AuthException,
  Integration,
  type IntegrationDefinition,
  isUnauthorizedStatusError,
  probeVerify,
  SdkException,
} from "@chatbotx.io/sdk"
import {
  LEADCONNECTOR_AUTHORIZE_URL,
  LEADCONNECTOR_DEFAULT_NAME,
  LEADCONNECTOR_SCOPES,
} from "./constants"
import {
  exchangeLeadConnectorCode,
  fetchLocation,
  leadConnectorAppId,
  refreshLeadConnectorAuth,
} from "./exchange"
import type { LeadConnectorAuthValue, LeadConnectorConfig } from "./schemas"

const config: IntegrationDefinition<
  LeadConnectorConfig,
  LeadConnectorAuthValue
> = {
  name: "leadConnector",
  connection: {
    kind: "integration",
    strategy: "oauth_redirect",
    multiAccount: false,
    autoConnectSingle: true,
    refreshBeforeVerify: true,
    configFields: [],
    authorizeUrl: ({ credential, callbackUrl, state }) => {
      const params = new URLSearchParams({
        response_type: "code",
        redirect_uri: callbackUrl,
        client_id: credential.clientId,
        scope: LEADCONNECTOR_SCOPES.join(" "),
        version_id: leadConnectorAppId(credential.clientId),
        state,
      })
      return `${LEADCONNECTOR_AUTHORIZE_URL}?${params.toString()}`
    },
    exchangeCode: exchangeLeadConnectorCode,
    describe: (auth) => ({
      sourceId: auth.metadata.locationId,
      displayName: auth.metadata.locationName ?? auth.metadata.locationId,
      authExpiresAt: auth.tokens.expiresAt,
    }),
    candidateToConfig: (auth) => ({
      locationId: auth.metadata.locationId,
      companyId: auth.metadata.companyId ?? null,
      locationName: auth.metadata.locationName ?? null,
    }),
    verify: async ({ auth }) =>
      await probeVerify(
        () => fetchLocation(auth.tokens.accessToken, auth.metadata.locationId),
        {
          label: `${LEADCONNECTOR_DEFAULT_NAME} connection`,
          expiresAt: auth.tokens.expiresAt,
          isRevoked: isUnauthorizedStatusError,
        },
      ),
    // Not a 401 check: a rejected client secret is also a 401 and must not
    // mark the connection as needing a reconnect.
    isRevokedTokenError: (error) => error instanceof AuthException,
  },
  actions: {},
  refreshAuth: async ({ auth }) => await refreshLeadConnectorAuth(auth),
  // Removing the app is the connection teardown's job: it must first check that
  // no other workspace uses the sub-account.
  disconnect: async () => undefined,
  handleRequest: () =>
    Promise.reject(
      new SdkException("LeadConnector does not expose request handlers"),
    ),
}

export const integration = new Integration(config)
