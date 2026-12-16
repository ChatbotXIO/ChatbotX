import type { z } from "zod"
import type { postFeedItemDraftContentResponse } from "@/features/social-post-feeds/schema"
import {
  type ComposerState,
  toggleDestination,
  updateTarget,
} from "./composer-state"
import {
  type PublishDestinationGroup,
  selectableDestinations,
} from "./publish-destination-options"

type FeedPrefill = z.infer<typeof postFeedItemDraftContentResponse>

/** The feed's destinations that can still publish, each with its network's own text; the composer's own start when none can. */
const withFeedTargets = (
  state: ComposerState,
  targets: FeedPrefill["targets"],
  groups: PublishDestinationGroup[],
): ComposerState => {
  const usable = new Set(selectableDestinations(groups).map(({ id }) => id))
  const kept = targets.filter((target) => usable.has(target.destinationId))
  return kept.length === 0
    ? state
    : kept.reduce<ComposerState>(
        (current, { destinationId, text }) =>
          updateTarget(
            toggleDestination(current, destinationId),
            destinationId,
            text ? { customised: true, text } : {},
          ),
        { ...state, targets: [] },
      )
}

/** The state with a feed item's text, link, picture, pages and signature filled in (the picture is imported by URL on save). */
export const withFeedPrefill = (
  state: ComposerState,
  prefill: FeedPrefill | undefined,
  groups: PublishDestinationGroup[],
): ComposerState =>
  prefill
    ? {
        ...withFeedTargets(state, prefill.targets, groups),
        signatureId: prefill.signatureId,
        linkUrl: prefill.linkUrl ?? "",
        media: prefill.imageUrl
          ? [
              {
                id: null,
                kind: "image",
                mimeType: "image/jpeg",
                name: prefill.imageUrl.split("/").pop() ?? prefill.imageUrl,
                url: prefill.imageUrl,
              },
            ]
          : [],
        text: prefill.text,
      }
    : state
