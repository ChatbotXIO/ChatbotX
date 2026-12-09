import {
  type ChannelPostCommentExportKind,
  type ChannelPostExportOptions,
  type ChannelPostExportSource,
  channelPostCommentExportService,
  channelPostCommentsService,
  channelPostExportService,
  channelPostManagementService,
  channelPostMetricsRefreshService,
  channelPostShareService,
  isChannelPostCommentExportKind,
  resolveExportOptions,
  workspaceService,
} from "@chatbotx.io/business"
import { refreshChannelPostNow } from "@chatbotx.io/channel-registry/channel-post-refresh"
import {
  isPostManagementChannel,
  POST_MANAGEMENT_CHANNELS,
} from "@chatbotx.io/utils/channel"
import { resolveLocale } from "@chatbotx.io/utils/ui-locale"
import type { z } from "zod"
import { assertWorkspaceNotBlocked } from "@/lib/workspace-quota"
import type {
  bulkUpdateChannelPostManagementRequest,
  deleteChannelPostCommentRequest,
  exportChannelPostCommentsRequest,
  likeChannelPostCommentRequest,
  listChannelPostAuthorsRequest,
  listChannelPostCommentsRequest,
  listChannelPostManagementRequest,
  listPickerChannelPostsRequest,
  mergeChannelPostCommentsRequest,
  startChannelPostCommentExportRequest,
  updateChannelPostManagementRequest,
} from "../schema/management"
import { exportHeaderLabels } from "./export-header-labels"

type ListInput = z.output<typeof listChannelPostManagementRequest>
type UpdateInput = z.output<typeof updateChannelPostManagementRequest>
type BulkUpdateInput = z.output<typeof bulkUpdateChannelPostManagementRequest>
type ListAuthorsInput = z.output<typeof listChannelPostAuthorsRequest>
type ListCommentsInput = z.output<typeof listChannelPostCommentsRequest>
type MergeCommentsInput = z.output<typeof mergeChannelPostCommentsRequest>
type LikeCommentInput = z.output<typeof likeChannelPostCommentRequest>
type ExportCommentsInput = z.output<typeof exportChannelPostCommentsRequest>
type DeleteCommentInput = z.output<typeof deleteChannelPostCommentRequest>
type StartCommentExportInput = z.output<
  typeof startChannelPostCommentExportRequest
>

/** Who is asking, as far as comment data goes: may they see phone numbers? */
export type CommentCaller = {
  canViewEmailAndPhone: boolean
  workspaceId: string
}

/**
 * Who starts a read-from-channel export: the comment caller plus the workspace
 * owner (whose plan gates the start) and the member to record on the file
 * (`null` for a workspace token, which has no session user).
 */
type CommentExportCaller = CommentCaller & {
  ownerId: string
  userId: string | null
}

/** The options of an export and its header row, ready for the service. */
type PreparedExportOptions = {
  headerRow?: string[]
  options?: ChannelPostExportOptions
}

/**
 * Checks the options (422) and, for `headerStyle: "labels"`, resolves the
 * header row from the builder's own messages in the requested locale (default:
 * the workspace language). Callers send no header text. Without options, or for
 * a kind the options do not apply to, nothing is resolved and the service
 * answers as it always did.
 */
const prepareExportOptions = async (input: {
  kind: string
  options: ChannelPostExportOptions | undefined
  source: ChannelPostExportSource
  workspaceId: string
}): Promise<PreparedExportOptions> => {
  const { options } = input
  if (!(options && isChannelPostCommentExportKind(input.kind))) {
    return { options }
  }
  const kind: ChannelPostCommentExportKind = input.kind
  const resolved = resolveExportOptions({ kind, options, source: input.source })
  if (resolved.headerStyle !== "labels") {
    return { options }
  }
  const locale =
    options.locale ??
    resolveLocale(
      (await workspaceService.findById({ id: input.workspaceId })).language,
    )
  return {
    headerRow: await exportHeaderLabels(resolved.columns, locale),
    options: { ...options, locale },
  }
}

/**
 * The channels a post list covers. The Posts list keeps to the Posts menu
 * channels: the sync also reads posts of channels it does not list (Zalo OA
 * articles, read only so an agent can send one). A list of what can be sent
 * covers every channel. An empty result means nothing can match.
 */
const listChannels = (
  requested: string[] | undefined,
  shareableOnly: boolean | undefined,
): string[] | undefined => {
  if (shareableOnly) {
    return requested
  }
  return requested?.length
    ? requested.filter(isPostManagementChannel)
    : [...POST_MANAGEMENT_CHANNELS]
}

/**
 * The management operations the public API and the page's session procedures
 * share: both parse their own request shape and call these, so a rule changes
 * in one place.
 */
export const channelPostManagementOperations = {
  /**
   * Reads the post from its channel inside the request and answers with the
   * result and the post as it is now (`null` once removed). An unknown post is
   * a not-found error before anything is read.
   */
  refreshNow: async (input: { id: string; workspaceId: string }) => {
    await channelPostManagementService.get(input)
    const outcome = await refreshChannelPostNow({
      channelPostId: input.id,
      workspaceId: input.workspaceId,
    })
    // `queued: true` is the deprecated acknowledgement of the earlier
    // background refresh; old clients validate it.
    if (outcome === "removed") {
      return { outcome, post: null, queued: true as const }
    }
    return {
      outcome,
      post: await channelPostManagementService.get(input),
      queued: true as const,
    }
  },

  /** Asks for fresh counts of the posts a page shows (background read, one per inbox). */
  refreshMetrics: async (workspaceId: string, ids: string[]) =>
    await channelPostMetricsRefreshService.requestMetricsRefresh({
      channelPostIds: ids,
      workspaceId,
    }),

  list: async (workspaceId: string, input: ListInput) => {
    const { cursor, hasComments, limit, shareableOnly, sort, ...filters } =
      input
    const channels = listChannels(filters.channels, shareableOnly)
    if (channels?.length === 0) {
      return { items: [] }
    }
    return await channelPostManagementService.list({
      cursor,
      filters: {
        ...filters,
        channels,
        // Only posts with comments are listed by default; a list of what can be
        // sent is about every post.
        hasComments: hasComments ?? !shareableOnly,
        ...(shareableOnly
          ? { shareable: channelPostShareService.shareCriteria() }
          : {}),
      },
      limit,
      sort,
      workspaceId,
    })
  },

  get: async (workspaceId: string, input: { id: string }) =>
    await channelPostManagementService.get({ id: input.id, workspaceId }),

  /** The picker's list: all posts of one inbox, so unsendable ones can show as disabled. */
  listForPicker: async (
    workspaceId: string,
    input: z.output<typeof listPickerChannelPostsRequest>,
  ) =>
    await channelPostManagementService.list({
      cursor: input.cursor,
      filters: {
        hasComments: false,
        inboxIds: [input.inboxId],
        ...(input.search ? { search: input.search } : {}),
      },
      limit: input.limit,
      sort: "newest",
      workspaceId,
    }),

  update: async (workspaceId: string, input: UpdateInput) =>
    await channelPostManagementService.update({
      id: input.id,
      settings: {
        hideComments: input.hideComments,
        hidePhoneComments: input.hidePhoneComments,
        skipComments: input.skipComments,
      },
      topicIds: input.topicIds,
      workspaceId,
    }),

  bulkUpdate: async (workspaceId: string, input: BulkUpdateInput) =>
    await channelPostManagementService.bulkUpdate({
      addTopicIds: input.addTopicIds,
      ids: input.ids,
      removeTopicIds: input.removeTopicIds,
      settings: {
        hideComments: input.hideComments,
        hidePhoneComments: input.hidePhoneComments,
        skipComments: input.skipComments,
      },
      workspaceId,
    }),

  listAuthors: async (workspaceId: string, input: ListAuthorsInput) =>
    await channelPostManagementService.listAuthors({
      channels: input.channels,
      inboxIds: input.inboxIds,
      workspaceId,
    }),

  listComments: async (caller: CommentCaller, input: ListCommentsInput) =>
    await channelPostCommentsService.list({
      canViewEmailAndPhone: caller.canViewEmailAndPhone,
      cursor: input.cursor,
      hasPhone: input.hasPhone,
      limit: input.limit,
      postId: input.id,
      search: input.search,
      workspaceId: caller.workspaceId,
    }),

  mergeComments: async (caller: CommentCaller, input: MergeCommentsInput) =>
    await channelPostCommentsService.mergeView({
      canViewEmailAndPhone: caller.canViewEmailAndPhone,
      cursor: input.cursor,
      hasPhone: input.hasPhone,
      limit: input.limit,
      postIds: input.postIds,
      search: input.search,
      workspaceId: caller.workspaceId,
    }),

  likeComment: async (workspaceId: string, input: LikeCommentInput) =>
    await channelPostCommentsService.like({
      commentId: input.commentId,
      createdAt: input.createdAt,
      liked: input.liked,
      postId: input.id,
      workspaceId,
    }),

  deleteComment: async (workspaceId: string, input: DeleteCommentInput) =>
    await channelPostCommentsService.delete({
      commentId: input.commentId,
      createdAt: input.createdAt,
      postId: input.id,
      workspaceId,
    }),

  /**
   * The one adapter of the public procedure and the download route: the list
   * `sort` travels apart from the filters, and omitted filters stay omitted
   * (the comment kinds refuse any filters).
   */
  exportComments: async (caller: CommentCaller, input: ExportCommentsInput) => {
    const { sort, ...filters } = input.filters ?? {}
    const prepared = await prepareExportOptions({
      kind: input.kind,
      options: input.options,
      source: "stored",
      workspaceId: caller.workspaceId,
    })
    return await channelPostExportService.build({
      canViewEmailAndPhone: caller.canViewEmailAndPhone,
      filters: input.filters ? filters : undefined,
      headerRow: prepared.headerRow,
      kind: input.kind,
      options: prepared.options,
      postIds: input.postIds,
      search: input.search,
      sort,
      workspaceId: caller.workspaceId,
    })
  },

  /**
   * Starts the background export that reads the comments from the channel. An
   * expired plan or trial is refused before anything is validated or queued.
   * Answers with the running export's id when the same posts and kind are
   * already being read.
   */
  startCommentExport: async (
    caller: CommentExportCaller,
    input: StartCommentExportInput,
  ) => {
    await assertWorkspaceNotBlocked(caller.ownerId)
    const prepared = await prepareExportOptions({
      kind: input.kind,
      options: input.options,
      source: "channel",
      workspaceId: caller.workspaceId,
    })
    return await channelPostCommentExportService.start({
      canViewEmailAndPhone: caller.canViewEmailAndPhone,
      headerRow: prepared.headerRow,
      kind: input.kind,
      options: prepared.options,
      postIds: input.postIds,
      userId: caller.userId,
      workspaceId: caller.workspaceId,
    })
  },

  /** The state of a started export, with a fresh signed link once it is uploaded. */
  getCommentExport: async (caller: CommentCaller, fileId: string) =>
    await channelPostCommentExportService.getStatus({
      canViewEmailAndPhone: caller.canViewEmailAndPhone,
      fileId,
      workspaceId: caller.workspaceId,
    }),
}
