"use client"

import { useQueries, useQueryClient } from "@tanstack/react-query"
import { useEffect, useMemo } from "react"
import { useWorkspaceRealtimeEvents } from "@/features/realtime/use-workspace-realtime-events"
import { orpc } from "@/lib/orpc/query"
import type { ComposerMedia, ComposerState } from "../lib/composer-state"

/**
 * Keeps the files current while the server converts them for the networks: the
 * shared files and each destination's own. Each file still `processing` is
 * read once and again when the `mediaLibraryFileChanged` event arrives (never
 * polled); when it settles every copy in the composer takes its new state, and
 * its new address when the file was replaced by a converted one.
 */
export const useMediaProcessingSync = ({
  onChange,
  state,
  workspaceId,
}: {
  onChange: (changes: Partial<ComposerState>) => void
  state: Pick<ComposerState, "media" | "targets">
  workspaceId: string
}): void => {
  const queryClient = useQueryClient()
  const waitingIds = [
    ...new Set(
      [state.media, ...state.targets.map((target) => target.media ?? [])]
        .flat()
        .flatMap((file) =>
          file.id && file.status === "processing" ? [file.id] : [],
        ),
    ),
  ]
  const reads = useQueries({
    queries: waitingIds.map((fileId) =>
      orpc.mediaLibraryAPI.getMediaLibraryFile.queryOptions({
        input: { fileId, workspaceId },
      }),
    ),
  })
  useWorkspaceRealtimeEvents({
    mediaLibraryFileChanged: () => {
      queryClient.invalidateQueries({
        queryKey: orpc.mediaLibraryAPI.getMediaLibraryFile.key(),
      })
    },
  })
  const settled = useMemo(
    () =>
      reads.flatMap((read) =>
        read.data && read.data.status !== "processing" ? [read.data] : [],
      ),
    [reads],
  )
  // Once a file settles it leaves `waitingIds`, so this runs again only for new results.
  useEffect(() => {
    if (settled.length === 0) {
      return
    }
    const byId = new Map(settled.map((file) => [file.id, file]))
    const settle = (files: ComposerMedia[]): ComposerMedia[] =>
      files.map((file) => {
        const read = file.id ? byId.get(file.id) : undefined
        return read
          ? {
              ...file,
              mimeType: read.mimeType,
              status: read.status,
              statusReason: read.statusReason,
              url: read.url,
            }
          : file
      })
    onChange({
      media: settle(state.media),
      targets: state.targets.map((target) =>
        target.media ? { ...target, media: settle(target.media) } : target,
      ),
    })
  }, [settled, state.media, state.targets, onChange])
}
