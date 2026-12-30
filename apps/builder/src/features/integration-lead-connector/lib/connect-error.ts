import type { ConnectErrorQueryCode } from "@chatbotx.io/utils/connection"
import { parseConnectErrorParam } from "@/lib/connect-error-param"

/** The sign-in outcomes this provider can return; the rest get the general message. */
const CONNECT_ERROR_KEYS = {
  account_in_use: "leadConnector.errors.accountInUse",
  already_connected: "leadConnector.errors.alreadyConnected",
  account_mismatch: "leadConnector.errors.accountMismatch",
  multiple_accounts: "leadConnector.errors.multipleAccounts",
  no_account: "leadConnector.errors.noAccount",
  scope_missing: "leadConnector.errors.scopeMissing",
  exchange_failed: "leadConnector.errors.exchangeFailed",
  provider_denied: "leadConnector.errors.providerDenied",
  provider_error: "leadConnector.errors.providerError",
  provider_unavailable: "leadConnector.errors.providerUnavailable",
  expired: "leadConnector.errors.expired",
} as const satisfies Partial<Record<ConnectErrorQueryCode, string>>

/** The message key for a `?connect_error=` value. The value itself is never shown. */
export const leadConnectorConnectErrorKey = (raw: string) => {
  const code = parseConnectErrorParam(raw)
  return code && code in CONNECT_ERROR_KEYS
    ? CONNECT_ERROR_KEYS[code as keyof typeof CONNECT_ERROR_KEYS]
    : "leadConnector.errors.general"
}
