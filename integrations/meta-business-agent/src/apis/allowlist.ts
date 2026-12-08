import { z } from "zod"
import {
  type MetaBusinessAgentCredentials,
  metaBusinessAgentClient,
} from "../lib/http-client"
import { pathSegment } from "../lib/path-segment"
import {
  type AllowlistEntry,
  type AllowlistInput,
  allowlistEntrySchema,
  allowlistSchema,
} from "../schemas"

const noContentSchema = z.undefined()
const ALLOWLIST_PATH = "agent_config/allowlist"

export const listAllowlist = (
  credentials: MetaBusinessAgentCredentials,
): Promise<AllowlistEntry[]> =>
  metaBusinessAgentClient.request(allowlistSchema, {
    ...credentials,
    method: "get",
    path: ALLOWLIST_PATH,
  })

/**
 * Meta answers a duplicate and a malformed number with the same 400, so a
 * caller that must tell them apart lists first.
 */
export const addAllowlistEntry = (
  credentials: MetaBusinessAgentCredentials,
  input: AllowlistInput,
): Promise<AllowlistEntry> =>
  metaBusinessAgentClient.request(allowlistEntrySchema, {
    ...credentials,
    method: "post",
    path: ALLOWLIST_PATH,
    json: input,
  })

/** A second delete is a 404 (`notFound`). */
export const deleteAllowlistEntry = async (
  credentials: MetaBusinessAgentCredentials,
  entryId: string,
): Promise<void> =>
  metaBusinessAgentClient.request(noContentSchema, {
    ...credentials,
    method: "delete",
    path: `${ALLOWLIST_PATH}/${pathSegment(entryId)}`,
  })
