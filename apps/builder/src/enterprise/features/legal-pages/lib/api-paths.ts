/**
 * Account-token only: `/v1/white-label` is listed in `ACCOUNT_API_TOKEN_PATH_PREFIXES`
 * (`lib/orpc/public-spec.ts`), which marks the operations for the document, CLI and MCP.
 */
export const LEGAL_PAGES_TOKEN_PATH = "/v1/white-label/legal-pages"
/** A POST that only reads: open to read-only tokens and never replayed from an idempotency key. */
export const LEGAL_PAGES_PREVIEW_TOKEN_PATH = `${LEGAL_PAGES_TOKEN_PATH}/preview`
