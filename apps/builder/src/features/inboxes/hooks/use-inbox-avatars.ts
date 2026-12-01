"use client"

import { useQueries } from "@tanstack/react-query"
import { useMemo } from "react"
import { orpc } from "@/lib/orpc/query"
import {
  type InboxAvatarResource,
  MAX_INBOX_AVATAR_IDS,
} from "../schema/action"

// A page picture rarely changes: one read per set of inboxes is enough.
const AVATAR_STALE_TIME_MS = 10 * 60 * 1000

const toAvatarMap = (
  results: ReadonlyArray<{ data?: { data: InboxAvatarResource[] } }>,
): Map<string, InboxAvatarResource> =>
  new Map(
    results.flatMap((result) =>
      (result.data?.data ?? []).map((entry) => [entry.inboxId, entry] as const),
    ),
  )

const chunk = (ids: readonly string[]): string[][] => {
  const chunks: string[][] = []
  for (let start = 0; start < ids.length; start += MAX_INBOX_AVATAR_IDS) {
    chunks.push(ids.slice(start, start + MAX_INBOX_AVATAR_IDS))
  }
  return chunks
}

/**
 * The page picture and profile link of each given inbox, by inbox id. Only
 * Facebook, Instagram and Threads inboxes have an entry; a missing one means
 * "show the channel's brand mark". More inboxes than one request reads are
 * fetched in several requests.
 */
export function useInboxAvatars(
  workspaceId: string,
  inboxIds: readonly string[],
): Map<string, InboxAvatarResource> {
  // Sorted and deduplicated so the same set of pages shares its cache entries.
  const chunks = useMemo(() => chunk([...new Set(inboxIds)].sort()), [inboxIds])
  return useQueries({
    queries: chunks.map((ids) => ({
      ...orpc.inboxesAPI.listInboxAvatarsAuthenticatedAPI.queryOptions({
        input: { inboxIds: ids, workspaceId },
      }),
      staleTime: AVATAR_STALE_TIME_MS,
    })),
    combine: toAvatarMap,
  })
}
