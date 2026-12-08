import { hasConnection } from "@chatbotx.io/business/conversions/setup-vocabulary"
import { isCustomerNotFound } from "../lib/event-errors"
import type { SendEventDraft } from "../lib/send-event"
import {
  useContactDestination,
  useConversionDestination,
} from "./use-conversions"

/** Why an event cannot go to the destination the draft names; null when nothing stands in the way. */
export type SendBlock =
  | "noConversation"
  | "loadFailed"
  | "noClickId"
  | "channelUnsupported"
  | "otherDestination"
  | "notConnected"

/**
 * The destination a draft sends to and whether it can: a chatted customer's is
 * the one of their latest conversation (and must be the locked one when the
 * dialog was opened from a destination), an in-store sale's is the one picked.
 */
export function useSendDestination(
  draft: SendEventDraft,
  lockedDestinationKey: string | null,
) {
  const contactDestination = useContactDestination(
    draft.kind === "chat" ? (draft.contact?.id ?? null) : null,
  )
  const key =
    draft.kind === "chat"
      ? (contactDestination.data?.destinationKey ?? null)
      : draft.destinationKey
  const destination = useConversionDestination(key)

  let block: SendBlock | null = null
  if (draft.kind === "chat" && contactDestination.isError) {
    // Only "not found" means the customer never chatted; any other failure is a read that can be repeated.
    block = isCustomerNotFound(contactDestination.error)
      ? "noConversation"
      : "loadFailed"
  } else if (
    draft.kind === "chat" &&
    contactDestination.data?.blocker === "channelUnsupported"
  ) {
    // No destination exists for this channel, so there is none to read or compare.
    block = "channelUnsupported"
  } else if (lockedDestinationKey && key && key !== lockedDestinationKey) {
    block = "otherDestination"
  } else if (destination.isError) {
    block = "loadFailed"
  } else if (destination.data && !hasConnection(destination.data.setup)) {
    block = "notConnected"
  } else if (draft.kind === "chat" && contactDestination.data?.blocker) {
    // Known before an event is chosen: nothing can be sent for this customer.
    block = contactDestination.data.blocker
  }
  const isChecking =
    key === null
      ? draft.kind === "chat" && contactDestination.isFetching
      : destination.isPending
  return {
    key,
    destination: destination.data ?? null,
    block,
    isChecking,
    retry: () => {
      if (contactDestination.isError || !destination.isError) {
        return contactDestination.refetch()
      }
      return destination.refetch()
    },
  }
}
