import type { ConnectErrorQueryCode } from "@chatbotx.io/utils/connection"

const GENERIC = "facebookAds.connectError.generic"
const STATE_MISMATCH = "facebookAds.connectError.stateMismatch"
const EXCHANGE_FAILED = "facebookAds.connectError.exchangeFailed"

/**
 * Copy for every `?connect_error=` code. An Ads connect returns
 * `state_mismatch`, `permission_denied`, `exchange_failed`, `provider_error`,
 * `provider_unavailable` and `internal_error` itself; `provider_denied` is a
 * cancelled consent. The other codes belong to other providers' flows and read
 * as the generic message.
 */
export const adsConnectErrorKey = {
  state_mismatch: STATE_MISMATCH,
  expired: STATE_MISMATCH,
  provider_denied: "facebookAds.connectError.providerDenied",
  exchange_failed: EXCHANGE_FAILED,
  provider_error: EXCHANGE_FAILED,
  provider_unavailable: "facebookAds.connectError.providerUnavailable",
  permission_denied: "facebookAds.connectError.permissionDenied",
  internal_error: GENERIC,
  no_candidates: GENERIC,
  already_connected: GENERIC,
  quota_exceeded: GENERIC,
  trial_expired: GENERIC,
  developer_token_missing: GENERIC,
  developer_token_not_approved: GENERIC,
  project_not_approved: GENERIC,
  api_not_enabled: GENERIC,
  credentials_invalid: GENERIC,
  scope_missing: GENERIC,
  legacy_upload_not_allowed: GENERIC,
  multiple_accounts: GENERIC,
  no_account: GENERIC,
  account_in_use: GENERIC,
  account_mismatch: GENERIC,
} as const satisfies Record<ConnectErrorQueryCode, string>
