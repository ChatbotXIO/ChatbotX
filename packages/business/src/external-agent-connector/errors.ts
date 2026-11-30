import { conflictException } from "../errors"

export const EXTERNAL_AGENT_CONNECTOR_CONFLICT_CODE =
  "externalAgentConnectorConflict"

/**
 * The connector moved on (another attempt, revoke or delete won the
 * compare-and-set) while this caller still held an older version. The caller
 * stops and re-reads; it never retries the same write blindly.
 */
export const externalAgentConnectorConflictException = () =>
  conflictException(
    "The external agent connector changed while this request was running",
    EXTERNAL_AGENT_CONNECTOR_CONFLICT_CODE,
  )

export const EXTERNAL_AGENT_CONNECTOR_EXISTS_CODE =
  "externalAgentConnectorExists"

/** A connector already exists for that provider and inbox. */
export const externalAgentConnectorExistsException = () =>
  conflictException(
    "An external agent connector already exists for this inbox",
    EXTERNAL_AGENT_CONNECTOR_EXISTS_CODE,
  )

export const EXTERNAL_AGENT_CONNECTOR_INVALID_TRANSITION_CODE =
  "externalAgentConnectorInvalidTransition"

/** The requested status change is not allowed from the connector's current status. */
export const externalAgentConnectorInvalidTransitionException = (
  from: string,
  to: string,
) =>
  conflictException(
    `An external agent connector cannot go from ${from} to ${to}`,
    EXTERNAL_AGENT_CONNECTOR_INVALID_TRANSITION_CODE,
  )
