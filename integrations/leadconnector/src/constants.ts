export const LEADCONNECTOR_API_BASE_URL =
  "https://services.leadconnectorhq.com/" as const
/** White-label authorize page: it shows the marketplace app, never the vendor brand. */
export const LEADCONNECTOR_AUTHORIZE_URL =
  "https://marketplace.leadconnectorhq.com/v2/oauth/chooselocation" as const
export const LEADCONNECTOR_API_VERSION = "v4"
export const LEADCONNECTOR_DEFAULT_NAME = "LeadConnector"
/** Ends the message of a failed write that the CRM may have carried out. */
export const LEADCONNECTOR_MAY_HAVE_SAVED = "; the change may have been saved"

export const LEADCONNECTOR_SCOPES = [
  "contacts.readonly",
  "contacts.write",
  "opportunities.readonly",
  "opportunities.write",
  "oauth.readonly",
  "oauth.write",
  "locations.readonly",
] as const

/** Three refresh attempts plus their backoff must fit inside the SDK's 10s refresh lock. */
export const LEADCONNECTOR_TOKEN_TIMEOUT_MS = 2500
export const LEADCONNECTOR_API_TIMEOUT_MS = 10_000

export const LEADCONNECTOR_PAGE_SIZE = 100
export const LEADCONNECTOR_MAX_PAGES = 50
/** How far before the sign-in start an install may be stamped (clock difference). */
export const LEADCONNECTOR_INSTALL_CLOCK_SKEW_MS = 5000
/** How long before the callback an install may be stamped and still belong to it. */
export const LEADCONNECTOR_INSTALL_MAX_AGE_MS = 60_000
export const LEADCONNECTOR_INSTALL_RETRY_DELAY_MS = 1000
/** An access token this close to expiry is refreshed before it is used to uninstall. */
export const LEADCONNECTOR_EXPIRY_MARGIN_MS = 60_000
