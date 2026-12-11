import type {
  ComposerMedia,
  ComposerState,
} from "@/features/social-posts/lib/composer-state"

/**
 * Where a finished video goes in the composer: the own files of the pages that
 * take video only, and the shared files when there is no such page. The
 * images stay.
 */
export const placeVideo = (
  state: ComposerState,
  files: ComposerMedia[],
  isVideoOnlyTarget: (destinationId: string) => boolean,
): ComposerState =>
  state.targets.some((target) => isVideoOnlyTarget(target.destinationId))
    ? {
        ...state,
        targets: state.targets.map((target) =>
          isVideoOnlyTarget(target.destinationId)
            ? { ...target, media: files }
            : target,
        ),
      }
    : { ...state, media: files }
