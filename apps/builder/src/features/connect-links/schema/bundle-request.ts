import {
  CONNECT_LINK_BUNDLE_NAME_MAX_LENGTH,
  CONNECT_LINK_DEFAULT_TTL_DAYS,
  CONNECT_LINK_MAX_TTL_DAYS,
  connectLinkBundleStatuses,
  integrationTypes,
} from "@chatbotx.io/database/partials"
import { isBigintId } from "@chatbotx.io/utils/bigint-id"
import { z } from "zod"

/** A decimal id inside the signed 64-bit range: anything else could only fail in SQL. */
const bigintIdString = (message: string) =>
  z.string().refine(isBigintId, { message })

const bundleIdField = bigintIdString("Invalid connect link id.").describe(
  "Standing connect link id, returned as `id` by `connectLinkBundles.create` or `connectLinkBundles.list`.",
)

const nameField = z
  .string()
  .trim()
  .max(CONNECT_LINK_BUNDLE_NAME_MAX_LENGTH)
  .describe(
    `Label shown in the link list (at most ${CONNECT_LINK_BUNDLE_NAME_MAX_LENGTH} characters). Empty or omitted: \`Link <today's date>\`.`,
  )

const providersField = z
  .array(integrationTypes)
  .min(1)
  .describe(
    'Channels the link offers, for example `["messenger", "instagram"]`. A channel can be added only while this workspace offers it in Settings > Channels > Connect link; one already on the link can always stay.',
  )

const expectedRevisionField = z
  .number()
  .int()
  .min(1)
  .describe(
    "`revision` from the latest `connectLinkBundles.get`, `list`, `update` or `rotate` response. A stale value is refused with 409 `connectLinkBundleStale`: read the link again and retry.",
  )

const cursorField = z
  .string()
  .optional()
  .describe("`nextCursor` from the previous page.")

const limitField = z.coerce
  .number()
  .int()
  .min(1)
  .max(100)
  .default(25)
  .describe("Items per page, up to 100.")

export const createConnectLinkBundleRequest = z.object({
  name: nameField.optional(),
  providers: providersField
    .optional()
    .describe(
      'Channels the link offers, for example `["messenger", "instagram"]`. Omit to offer every channel this workspace can connect by link (the ones Settings > Channels > Connect link ticks by default).',
    ),
  expiresInDays: z
    .number()
    .int()
    .min(1)
    .max(CONNECT_LINK_MAX_TTL_DAYS)
    .nullable()
    .optional()
    .describe(
      `Link lifetime in days (default ${CONNECT_LINK_DEFAULT_TTL_DAYS}, maximum ${CONNECT_LINK_MAX_TTL_DAYS}). \`null\` keeps the link until it is turned off.`,
    ),
})

export const getConnectLinkBundleRequest = z.object({ id: bundleIdField })

export const listConnectLinkBundlesRequest = z.object({
  cursor: cursorField,
  limit: limitField,
  status: connectLinkBundleStatuses
    .optional()
    .describe("Only links in this state. Omit to list all, active ones first."),
})

export const listConnectLinkBundleAccountsRequest = z.object({
  id: bundleIdField,
  cursor: bigintIdString("Invalid cursor.")
    .optional()
    .describe("`nextCursor` from the previous page."),
  limit: limitField,
})

export const updateConnectLinkBundleRequest = z.object({
  id: bundleIdField,
  name: nameField
    .optional()
    .describe("New label. Omit to keep the current one."),
  providers: providersField
    .optional()
    .describe(
      "The full new channel list, not a delta. Omit to keep the current one. Removing a channel immediately cancels that channel's connections still in progress.",
    ),
  expectedRevision: expectedRevisionField,
})

export const rotateConnectLinkBundleRequest = z.object({
  id: bundleIdField,
  expectedRevision: expectedRevisionField,
})
