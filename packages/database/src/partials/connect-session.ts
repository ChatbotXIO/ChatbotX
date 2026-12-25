import { z } from "zod"

/** Where an account the picker lists is already connected, seen from the workspace connecting. */
export const connectedWhereScopes = z.enum([
  "this_workspace",
  "other_workspace",
])
export type ConnectedWhere = z.infer<typeof connectedWhereScopes>

export {
  type ConnectionConfigField,
  type ConnectSessionNextAction,
  connectionConfigFieldSchema,
  connectSessionNextActionSchema,
} from "@chatbotx.io/utils/connection"

/** One selectable target surfaced during `awaiting_selection` — no tokens. */
export const connectSessionTargetSchema = z.object({
  id: z.string(),
  name: z.string(),
  avatarUrl: z.string().optional(),
  selectable: z.boolean(),
  disabledReason: z
    .string()
    .optional()
    .describe(
      'Why a non-selectable target cannot be connected, when it is not simply already connected. Known values: `insufficientPermissions` (the authorizing user lacks full admin access to the account), `missingAccessToken` (the provider returned no access token for it). Treat unknown values as a generic "unavailable".',
    ),
  alreadyConnected: connectedWhereScopes.optional(),
})
export type ConnectSessionTarget = z.infer<typeof connectSessionTargetSchema>

/** Durable per-target lease used to serialize concurrent connect attempts. */
export const connectSessionTargetClaimSchema = z.object({
  ownerToken: z.string().min(1),
  expiresAt: z.string().datetime(),
})
export type ConnectSessionTargetClaim = z.infer<
  typeof connectSessionTargetClaimSchema
>

/**
 * Per-target result of a connection attempt. Structurally aligned with
 * the `CONNECT_ITEM_STATUSES`/`CONNECT_FAILURE_REASONS` vocabulary in
 * `packages/business/src/inbox/connect-outcome-types.ts` (kept in the
 * database layer as plain strings — that file cannot be imported here,
 * business depends on database, never the reverse).
 */
export const connectSessionOutcomeSchema = z.object({
  targetId: z.string(),
  status: z.enum(["connected", "duplicated", "limitReached", "failed"]),
  connectionId: z.string().optional(),
  reason: z
    .enum([
      "notSelectable",
      "alreadyConnected",
      "channelLimit",
      "workspaceLimit",
      "providerRejected",
      "providerUnavailable",
      "internalError",
      "inProgress",
      "unknown",
    ])
    .optional(),
  detail: z.string().optional(),
})
export type ConnectSessionOutcome = z.infer<typeof connectSessionOutcomeSchema>

/**
 * `ConnectSession.requestContext` of a session started from a pasted Meta System
 * User token (no OAuth round trip). The picker accepts an account whose only
 * Meta app is its own only for such a session.
 */
export const SYSTEM_USER_SESSION_CONTEXT = {
  kind: "messengerSystemUserToken",
} as const

export const isSystemUserSession = (session: {
  requestContext?: unknown
}): boolean =>
  typeof session.requestContext === "object" &&
  session.requestContext !== null &&
  "kind" in session.requestContext &&
  session.requestContext.kind === SYSTEM_USER_SESSION_CONTEXT.kind
