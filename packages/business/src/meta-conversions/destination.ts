import {
  type MetaCapiDestinationRow,
  metaCapiDestinationRepository,
} from "@chatbotx.io/database/repositories"
import {
  inboxOfDestinationKey,
  metaDestinationKey,
} from "../conversions/destination-key"
import { type CapiConnection, resolveCapiConnection } from "./connection-state"
import { MetaConversionsRequestError } from "./errors"

/** More connected destinations than this are not all named in the error: the caller lists them. */
const MAX_LISTED_DESTINATION_KEYS = 10

/** A Conversions API destination of the workspace, with the key callers use and its setup state. */
export type MetaDestination = MetaCapiDestinationRow & {
  destinationKey: string
  connection: CapiConnection
}

const toDestination = (row: MetaCapiDestinationRow): MetaDestination => ({
  ...row,
  destinationKey: metaDestinationKey(row),
  connection: resolveCapiConnection(row.channel, row),
})

/** Every Conversions API capable integration of the workspace; three queries, never a token. */
export async function listMetaDestinations(
  workspaceId: string,
): Promise<MetaDestination[]> {
  const rows = await metaCapiDestinationRepository.listByWorkspace(workspaceId)
  return rows.map(toDestination)
}

/**
 * The destination a `destinationKey` names, resolved inside the workspace: the
 * integration is read through its inbox, never from the key alone. A key that
 * names only an integration (its inbox is gone) resolves to nothing.
 */
export async function resolveMetaDestination(input: {
  workspaceId: string
  destinationKey: string
}): Promise<MetaDestination | null> {
  const inbox = inboxOfDestinationKey(input.destinationKey)
  if (!inbox) {
    return null
  }
  const row = await metaCapiDestinationRepository.findByInbox({
    channel: inbox.channel,
    workspaceId: input.workspaceId,
    inboxId: inbox.inboxId,
  })
  return row ? toDestination(row) : null
}

/**
 * The destination an offline send goes to: the named one, else the only
 * connected one. With several connected the error lists the valid keys, so the
 * caller never has to guess an id.
 */
export async function selectConnectedDestination(input: {
  workspaceId: string
  destinationKey?: string
}): Promise<MetaDestination> {
  if (input.destinationKey) {
    const destination = await resolveMetaDestination({
      workspaceId: input.workspaceId,
      destinationKey: input.destinationKey,
    })
    if (!destination) {
      throw new MetaConversionsRequestError("destinationNotFound")
    }
    if (destination.connection !== "connected") {
      throw new MetaConversionsRequestError("destinationNotConnected")
    }
    return destination
  }

  const connected = (await listMetaDestinations(input.workspaceId)).filter(
    (destination) => destination.connection === "connected",
  )
  const [only] = connected
  if (connected.length === 1 && only) {
    return only
  }
  if (connected.length === 0) {
    throw new MetaConversionsRequestError("destinationNotConnected")
  }
  const keys = connected
    .slice(0, MAX_LISTED_DESTINATION_KEYS)
    .map((destination) => destination.destinationKey)
    .join(", ")
  throw new MetaConversionsRequestError(
    "destinationRequired",
    connected.length > MAX_LISTED_DESTINATION_KEYS
      ? `Choose a destination with destinationKey. ${connected.length} are connected; the first ${MAX_LISTED_DESTINATION_KEYS} are ${keys}. List them with conversionDestinations.list and connected=true.`
      : `Choose a destination with destinationKey. Valid keys: ${keys}.`,
  )
}
