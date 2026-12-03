import type { ExternalAgentConnectorErrorCode } from "@chatbotx.io/database/partials"

/** Plain-language reason a store connection attempt failed, one per stored code. */
export const CONNECT_FAILURE_KEYS = {
  invalidAppUrl: "metaBusinessAgent.storeConnection.errors.invalidAppUrl",
  nameTaken: "metaBusinessAgent.storeConnection.errors.nameTaken",
  providerRejected: "metaBusinessAgent.storeConnection.errors.providerRejected",
  providerUnavailable:
    "metaBusinessAgent.storeConnection.errors.providerUnavailable",
  smokeTestFailed: "metaBusinessAgent.storeConnection.errors.smokeTestFailed",
  toolSetupFailed: "metaBusinessAgent.storeConnection.errors.toolSetupFailed",
} as const satisfies Record<ExternalAgentConnectorErrorCode, string>
