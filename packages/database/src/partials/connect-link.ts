import { z } from "zod"

export const connectLinkStatuses = z.enum([
  "pending",
  "in_progress",
  "connected",
  "expired",
  "revoked",
])
export type ConnectLinkStatus = z.infer<typeof connectLinkStatuses>

export const connectLinkPurposes = z.enum(["connect", "reconnect"])
export type ConnectLinkPurpose = z.infer<typeof connectLinkPurposes>

/** Default and maximum lifetime of a durable connect link. */
export const CONNECT_LINK_DEFAULT_TTL_DAYS = 7
export const CONNECT_LINK_MAX_TTL_DAYS = 30
