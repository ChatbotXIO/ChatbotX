import { ChatbotXException } from "../errors"

/** The connector's token was not issued for the data area being read. */
export const externalAgentScopeMissingException = () =>
  new ChatbotXException(
    "The external agent connector may not read this data",
    "externalAgentScopeMissing",
    403,
  )

/** Trial expired, owner blocked or deletion scheduled: nothing is served. */
export const externalAgentWorkspaceFrozenException = () =>
  new ChatbotXException(
    "The workspace is not available",
    "externalAgentWorkspaceFrozen",
    403,
  )
