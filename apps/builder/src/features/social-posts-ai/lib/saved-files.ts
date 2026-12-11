import {
  type ComposerContent,
  type ComposerMedia,
  type ComposerPost,
  type ComposerState,
  fromMediaResource,
} from "@/features/social-posts/lib/composer-state"

/** Files that were sent by address (a product's image) and are library files now: address to the library file. */
export type SavedFiles = ReadonlyMap<string, ComposerMedia>

/** The address of a sent file, if it was sent by address. */
const addressOf = (file: { url?: string | null }): string | null =>
  file.url ?? null

/**
 * What a save made of the files it sent by address, for the shared files and
 * for each destination's own files: the files the server stored, in the order
 * they were sent. A list the server stored with another length is not paired
 * (nothing is guessed).
 */
export const savedFilesOf = (
  sent: Partial<ComposerContent>,
  stored: ComposerPost,
): Map<string, ComposerMedia> => {
  const saved = new Map<string, ComposerMedia>()
  const pair = (
    sentFiles: readonly { url?: string | null }[] | null | undefined,
    storedFiles: readonly ComposerMedia[] | null | undefined,
  ) => {
    if (
      !(sentFiles && storedFiles) ||
      sentFiles.length !== storedFiles.length
    ) {
      return
    }
    sentFiles.forEach((file, index) => {
      const address = addressOf(file)
      const library = storedFiles[index]
      if (address && library?.id) {
        saved.set(address, library)
      }
    })
  }
  pair(sent.media, stored.media?.map(fromMediaResource))
  for (const target of sent.targets ?? []) {
    const own = stored.targets?.find(
      (item) => item.destination.id === target.destinationId,
    )
    pair(
      target.media,
      own?.overridesMedia ? own.media.map(fromMediaResource) : null,
    )
  }
  return saved
}

/** The files with every one that was known by address swapped for the library file the save made of it. */
export const swapSavedFiles = (
  files: readonly ComposerMedia[],
  saved: SavedFiles,
): ComposerMedia[] =>
  files.map((file) => (file.id === null && saved.get(file.url)) || file)

/**
 * The composer's state after a save that keeps it open: the shared files and
 * each destination's own files that were known by address are the library
 * files now, so the next save sends them by id and never imports the address
 * again.
 */
export const applySavedFiles = (
  state: ComposerState,
  saved: SavedFiles,
): ComposerState =>
  saved.size === 0
    ? state
    : {
        ...state,
        media: swapSavedFiles(state.media, saved),
        targets: state.targets.map((target) =>
          target.media
            ? { ...target, media: swapSavedFiles(target.media, saved) }
            : target,
        ),
      }
