import { z } from "zod"

// An outside AI that ChatbotX issues a credential to (see ExternalAgentConnector).
export const externalAgentProviders = z.enum(["metaBusinessAgent"])
export type ExternalAgentProvider = z.infer<typeof externalAgentProviders>

// Data areas the issued token may read. Stored as plain `text[]` (not a pg
// enum), so a new scope is only an enum value, never a migration.
export const externalAgentDataScopes = z.enum(["catalog"])
export type ExternalAgentDataScope = z.infer<typeof externalAgentDataScopes>

export const externalAgentConnectorStatuses = z.enum([
  "pending",
  "active",
  "failed",
  "revoking",
])
export type ExternalAgentConnectorStatus = z.infer<
  typeof externalAgentConnectorStatuses
>

// A code only: the UI translates it, raw provider details go to the log.
export const externalAgentConnectorErrorCodes = z.enum([
  "invalidAppUrl",
  "nameTaken",
  "providerRejected",
  "providerUnavailable",
  "toolSetupFailed",
  "smokeTestFailed",
])
export type ExternalAgentConnectorErrorCode = z.infer<
  typeof externalAgentConnectorErrorCodes
>
