import { socialPostRepository } from "@chatbotx.io/database/repositories"
import {
  type DestinationChoice,
  DestinationChoiceError,
  notFoundException,
} from "../errors"
import { publishDestinationService } from "../publish-destination/service"

const NUMERIC_ID = /^\d{1,30}$/

export const DESTINATION_UNMATCHED_CODE = "destinationUnmatched"
export const DESTINATION_AMBIGUOUS_CODE = "destinationAmbiguous"
export const NO_DESTINATION_READY_CODE = "noDestinationReady"

type Destination = {
  id: string
  name: string | null
  provider: string
}

const choiceOf = (destination: Destination): DestinationChoice => ({
  channel: destination.provider,
  id: destination.id,
  name: destination.name ?? destination.provider,
})

const sameText = (a: string | null, b: string): boolean =>
  a !== null && a.trim().toLowerCase() === b.toLowerCase()

/** One entry of `destinations`: an id, a page name (any case) or a channel name (`instagram`). */
const resolveOne = (
  entry: string,
  connected: readonly Destination[],
  ready: readonly Destination[],
): string[] => {
  const wanted = entry.trim()
  const byId = connected.find((destination) => destination.id === wanted)
  if (byId) {
    return [byId.id]
  }
  if (NUMERIC_ID.test(wanted)) {
    throw notFoundException("Destination not found")
  }
  const byName = connected.filter((destination) =>
    sameText(destination.name, wanted),
  )
  if (byName.length > 1) {
    throw new DestinationChoiceError({
      code: DESTINATION_AMBIGUOUS_CODE,
      fix: "Send the id of the destination you mean instead of its name.",
      message: `More than one destination is named "${wanted}".`,
      options: byName.map(choiceOf),
    })
  }
  if (byName.length === 1) {
    return [byName[0].id]
  }
  const byChannel = ready.filter((destination) =>
    sameText(destination.provider, wanted),
  )
  if (byChannel.length > 0) {
    return byChannel.map((destination) => destination.id)
  }
  throw new DestinationChoiceError({
    code: DESTINATION_UNMATCHED_CODE,
    fix: "Send a destination id or name from `publishDestinations.list`, or a channel name such as `instagram`.",
    message: `No destination matches "${wanted}".`,
    options: connected.map(choiceOf),
  })
}

/**
 * The destinations a Posts AI call is for, as ids. `destinations` holds ids,
 * page names (any case) or channel names (`instagram` is every ready
 * Instagram destination). Omitted or empty: the destinations of the
 * workspace's most recent post that are still ready, and with no such post (a
 * new workspace, or every one of them disconnected) every ready destination. An id
 * that is not this workspace's is 404, a name that is not found or is shared
 * by two pages is 422 with the choices as `options`, and no ready destination at all is 422
 * `noDestinationReady`. Nothing here depends on one channel.
 */
export async function resolveDestinations(props: {
  destinations?: string[]
  workspaceId: string
}): Promise<string[]> {
  const { destinations: connected } = await publishDestinationService.list({
    connectedOnly: true,
    workspaceId: props.workspaceId,
  })
  const ready = connected.filter((destination) => destination.state === "ready")
  const entries = props.destinations ?? []
  if (entries.length === 0) {
    if (ready.length === 0) {
      throw new DestinationChoiceError({
        code: NO_DESTINATION_READY_CODE,
        fix: "Connect a page or account to post to, then call again.",
        message: "No destination is ready to publish.",
        options: connected.map(choiceOf),
        url: `/space/${props.workspaceId}/posts/connect`,
      })
    }
    const lastUsed = new Set(
      await socialPostRepository.latestPostDestinationIds({
        workspaceId: props.workspaceId,
      }),
    )
    const usedAgain = ready.filter((destination) =>
      lastUsed.has(destination.id),
    )
    return (usedAgain.length > 0 ? usedAgain : ready).map(
      (destination) => destination.id,
    )
  }
  return [
    ...new Set(entries.flatMap((entry) => resolveOne(entry, connected, ready))),
  ]
}
