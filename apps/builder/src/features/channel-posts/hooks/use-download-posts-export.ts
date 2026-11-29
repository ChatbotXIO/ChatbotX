"use client"

import type { ChannelPostExportOptions } from "@chatbotx.io/business"
import { useTranslations } from "next-intl"
import { useCallback, useState } from "react"
import { toast } from "sonner"
import {
  downloadPostsExport,
  EXPORT_FAILURE_MESSAGE_KEYS,
} from "../lib/download-export"
import { type PostsExportKind, postsExportUrl } from "../lib/posts-list-input"

/**
 * Downloads the comments or phone numbers of posts through the export route
 * with a toast for the outcome (including "message quota used up" and "plan expired"), instead of
 * navigating to the route, whose error answer would be saved as a file.
 */
export const useDownloadPostsExport = (
  workspaceId: string,
): {
  /** Resolves `true` when the file was saved. */
  download: (
    kind: PostsExportKind,
    postIds: readonly string[],
    options?: ChannelPostExportOptions,
  ) => Promise<boolean>
  isDownloading: boolean
} => {
  const t = useTranslations()
  const [isDownloading, setIsDownloading] = useState(false)

  const download = useCallback(
    async (
      kind: PostsExportKind,
      postIds: readonly string[],
      options?: ChannelPostExportOptions,
    ): Promise<boolean> => {
      setIsDownloading(true)
      try {
        const outcome = await downloadPostsExport(
          postsExportUrl(workspaceId, kind, postIds, options),
        )
        if (outcome.status !== "saved") {
          toast.error(t(EXPORT_FAILURE_MESSAGE_KEYS[outcome.status]))
          return false
        }
        if (outcome.truncated) {
          toast.warning(t("posts.export.truncated"))
        }
        return true
      } finally {
        setIsDownloading(false)
      }
    },
    [t, workspaceId],
  )

  return { download, isDownloading }
}
