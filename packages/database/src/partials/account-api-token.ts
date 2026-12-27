import { z } from "zod"

/**
 * Explicit grants of an account-wide API token (`cbx_acc_`). There is no
 * "all scopes" null here: an agency credential gets only what it was issued,
 * and a scope added later never widens an existing token.
 *
 * - `workspaces:provision`: create, list and read the workspaces the account owns.
 * - `connect_links`: issue and manage connect links, and read connections to
 *   pick a reconnect target.
 * - `workspaces:rename` / `workspaces:delete`: separately authorized changes.
 * - `workspace_data`: everything else inside an owned workspace (inbox,
 *   contacts, flows, ...), acting with the token's permission.
 */
export const accountApiTokenScopes = z.enum([
  "workspaces:provision",
  "connect_links",
  "workspaces:rename",
  "workspaces:delete",
  "workspace_data",
  "ai_credit_usage",
])
export type AccountApiTokenScope = z.infer<typeof accountApiTokenScopes>

/** What agency onboarding credentials get unless more is asked for. */
export const DEFAULT_ACCOUNT_API_TOKEN_SCOPES: AccountApiTokenScope[] = [
  "workspaces:provision",
  "connect_links",
]

export const MAX_ACCOUNT_API_TOKENS = 10
export const ACCOUNT_API_TOKEN_PREFIX = "cbx_acc_"
