import { createHash } from "node:crypto"
import { createId } from "@chatbotx.io/utils"
import type { NodeVisits } from "@chatbotx.io/worker-config"

/**
 * A flow execution key is the BullMQ job id (plus its creation time) of the run
 * it belongs to: stable across that job's retries, so a retry is not a new
 * occurrence. A run without a job id gets a random one with one of these
 * prefixes, which a retry would not reproduce.
 */
const RANDOM_KEY_PREFIXES = ["flow-inline-", "integration-job-"] as const

export const mintRandomFlowExecutionKey = (
  prefix: (typeof RANDOM_KEY_PREFIXES)[number],
): string => `${prefix}${createId()}`

/** True when a retry of the run would reproduce `key`. */
export const isDurableFlowExecutionKey = (
  key: string | undefined,
): key is string =>
  Boolean(key) && !RANDOM_KEY_PREFIXES.some((prefix) => key?.startsWith(prefix))

/**
 * A hash of one occurrence of a flow action: the run's key, the node visits
 * (so a deliberate loop is a new occurrence) and `identity`. Undefined when a
 * retry would not reproduce the key, so nothing can be deduplicated.
 */
export const durableFlowIdentityHash = (
  flowExecutionKey: string | undefined,
  nodeVisits: NodeVisits | undefined,
  identity: Record<string, string> & {
    flowExecutionKey?: never
    nodeVisits?: never
  },
): string | undefined =>
  isDurableFlowExecutionKey(flowExecutionKey)
    ? createHash("sha256")
        .update(JSON.stringify({ flowExecutionKey, nodeVisits, ...identity }))
        .digest("hex")
    : undefined
