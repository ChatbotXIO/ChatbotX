import { createHash } from "node:crypto"

type FlowActionKeyEntity = string | { id: string }

const getFlowActionKeyPart = (entity: FlowActionKeyEntity): string =>
  typeof entity === "string" ? entity : entity.id

/** The conversation and contact inbox that own one keyword queue. */
export type QueueKeyProps = { conversationId: string; contactInboxId: string }

export const getKey = (props: QueueKeyProps) =>
  `automated-response:${props.conversationId}-${props.contactInboxId}:messages`

/**
 * The queue every writer pushes to: `{ id, createdAt }` entries, or a bare id
 * when the message's `createdAt` is unknown. `getKey` is the legacy queue; the
 * reader still drains it for entries left from before the writers moved.
 */
export const getRefKey = (props: QueueKeyProps): string => `${getKey(props)}:v2`

/**
 * Messages a job read with its batch besides its own trigger: message id → the
 * trigger message id of that job. A job whose trigger is gone from the queue
 * stops only when it is on record here (see `processPendingMessages`).
 */
export const getTakenKey = (props: QueueKeyProps): string =>
  `${getKey(props)}:taken`

/**
 * Queue and taken keys outlive the job delay (at most 180 s), retries and a
 * backlogged worker; not shorter than the 10,000 s the previous release kept
 * entries with the default timing. A taken record is written only for a
 * batch of several messages, so it stays small.
 */
export const QUEUE_KEY_MIN_TTL_SECONDS = 3 * 60 * 60

export const getFlowActionKey = (props: {
  conversationId: FlowActionKeyEntity
  contactInboxId: FlowActionKeyEntity
  action: string
}) => {
  const actionHash = createHash("sha256")
    .update(props.action)
    .digest("hex")
    .slice(0, 16)
  const conversationId = getFlowActionKeyPart(props.conversationId)
  const contactInboxId = getFlowActionKeyPart(props.contactInboxId)

  return `automated-response:flow-action:${conversationId}-${contactInboxId}:${actionHash}`
}
