import { createHash } from "node:crypto"

type FlowActionKeyEntity = string | { id: string }

const getFlowActionKeyPart = (entity: FlowActionKeyEntity): string =>
  typeof entity === "string" ? entity : entity.id

export const getKey = (props: {
  conversationId: string
  contactInboxId: string
}) =>
  `automated-response:${props.conversationId}-${props.contactInboxId}:messages`

/**
 * The queue every writer pushes to: `{ id, createdAt }` entries, or a bare id
 * when the message's `createdAt` is unknown. `getKey` is the legacy queue; the
 * reader still drains it for entries left from before the writers moved.
 */
export const getRefKey = (props: {
  conversationId: string
  contactInboxId: string
}): string => `${getKey(props)}:v2`

/**
 * Messages a job read with its batch besides its own trigger: message id → the
 * trigger message id of that job. A job whose trigger is gone from the queue
 * stops only when it is on record here (see `processPendingMessages`).
 */
export const getTakenKey = (props: {
  conversationId: string
  contactInboxId: string
}): string => `${getKey(props)}:taken`

/**
 * Queue and ownership keys outlive the job delay (at most 180 s), retries and
 * a backlogged worker; not shorter than the 10,000 s the previous release kept
 * entries with the default timing.
 */
export const QUEUE_KEY_MIN_TTL_SECONDS = 3 * 60 * 60

/**
 * Long enough for the follow-up job of a recorded message to run (it starts
 * right after the job that took it, plus its delay of at most 180 s). Once
 * expired, that job goes on as before: never an unanswered message.
 */
export const TAKEN_RECORD_TTL_SECONDS = 30 * 60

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
