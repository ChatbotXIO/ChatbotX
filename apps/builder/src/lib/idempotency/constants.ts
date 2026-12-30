import { LEGAL_PAGES_PREVIEW_TOKEN_PATH } from "@/enterprise/features/legal-pages/lib/api-paths"
import {
  ADS_BULK_UPDATE_ENTITIES_PATH,
  ADS_DECIDE_STAGED_CHANGE_PATH,
  ADS_DELETE_ENTITY_PATH,
  ADS_DUPLICATE_ENTITY_PATH,
  ADS_PREVIEW_BULK_CHANGE_PATH,
  ADS_STAGED_CHANGES_PATH,
} from "@/features/ads/lib/api-paths"
import { AI_FILES_SEARCH_TOKEN_PATH } from "@/features/ai-files/lib/api-paths"
import { CONTACTS_SEARCH_TOKEN_PATH } from "@/features/contacts/lib/api-paths"
import {
  META_BUSINESS_AGENT_TOOL_PATH,
  META_BUSINESS_AGENT_TOOL_TEST_RUN_PATH,
  META_BUSINESS_AGENT_TOOLS_PATH,
} from "@/features/meta-business-agent/api/public-base"

import { WEBHOOK_SIGNING_SECRET_ROTATE_PATH } from "@/features/webhooks/lib/api-paths"

export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key"
export const IDEMPOTENT_REPLAYED_HEADER = "Idempotent-Replayed"
export const MAX_IDEMPOTENCY_KEY_LENGTH = 255
export const IDEMPOTENCY_RETENTION_HOURS = 24

/**
 * Routes whose response must never be stored for an idempotency replay (24 hours):
 * POST routes that only read (the filter body does not fit a query string), whose
 * stored answer would go stale, and routes that answer with secret-bearing data
 * (a tool definition with a fixed credential, a test run's upstream answer). The
 * path is the match, whatever the method.
 */
export const IDEMPOTENCY_EXEMPT_PATHS: ReadonlySet<string> = new Set([
  // Search reflects the current index; replaying a cached result would be stale.
  AI_FILES_SEARCH_TOKEN_PATH,
  // A contact list read with its filter in the body: the rows change as contacts
  // do, and a stored replay would keep contact data for 24 hours.
  CONTACTS_SEARCH_TOKEN_PATH,
  "/v1/broadcasts/audience/preview",
  // Next run times depend on the current time, so a replayed response would go stale.
  "/v1/broadcasts/preview-recurrence",
  // A dry run of a mapping: nothing is written, and the verdict depends on
  // the workspace's current custom fields.
  "/v1/inbound-webhooks/preview-mapping",
  // Read-only lookups that take their ids in the body: the answer follows the
  // workspace's current resources and installs, so a replay would go stale.
  "/v1/templates/dependencies-preview",
  // A one-time handoff code must not replay a prior browser sign-in URL.
  "/v1/me/web-handoff",
  "/v1/templates/locked-resources",
  // Read-only: the comments of several posts take their ids in the body, and
  // the export builds a file from the comments as they are now; a replay would
  // hand back comments that were since added, hidden or deleted.
  "/v1/channel-posts/management/merge-view",
  "/v1/channel-posts/management/export",
  // Dry runs of a post: nothing is written, and the verdict follows the
  // account's current status and the workspace's files, so a replay would go stale.
  "/v1/posts/validate",
  "/v1/posts/preview",
  // A test run of a connector tool returns the upstream API's answer, which can
  // hold customer data or tokens: it is never stored for a replay.
  META_BUSINESS_AGENT_TOOL_TEST_RUN_PATH,
  // Creating or changing a tool answers with its whole definition, and a fixed
  // header or body value can be a secret: the answer is never stored for 24 hours.
  // (These paths are shared with the reads and the delete of the same resource,
  // which skip or do not need replay protection.)
  META_BUSINESS_AGENT_TOOLS_PATH,
  META_BUSINESS_AGENT_TOOL_PATH,
  // The ads delete, duplicate and bulk change keep their own durable ledger (`AdsChangeRequest`,
  // scoped to workspace, caller and, for an OAuth client, the person it acts for): the
  // outer cache is keyed by credential only, so it could replay one workspace's or
  // person's answer to another.
  ADS_BULK_UPDATE_ENTITIES_PATH,
  ADS_DELETE_ENTITY_PATH,
  ADS_DUPLICATE_ENTITY_PATH,
  // Staging spends a one-use preview token and the decision is a state change under a row lock: both answer a
  // repeat from the staged record itself, and an answer such as `confirmSpendRequired` must never be replayed for 24 hours.
  ADS_STAGED_CHANGES_PATH,
  ADS_DECIDE_STAGED_CHANGE_PATH,
  // The bulk preview's one-use token must never come out of the outer cache (it is keyed by credential only).
  ADS_PREVIEW_BULK_CHANGE_PATH,
  // Rotation answers with the new signing secret: never stored for 24 hours.
  WEBHOOK_SIGNING_SECRET_ROTATE_PATH,
  // A dry run of the legal pages: nothing is written, and the text follows the
  // saved details and the domain as they are now, so a replay would go stale.
  LEGAL_PAGES_PREVIEW_TOKEN_PATH,
  // Pasting a Meta dataset ID and access token: the request carries a credential
  // that must not even be fingerprinted for 24 hours, and a replay would report a
  // connection the member may have removed since.
  ...(["whatsapp", "messenger", "instagram"] as const).map(
    (channel) => `/v1/${channel}-channels/{id}/capi/custom-connection`,
  ),
])
