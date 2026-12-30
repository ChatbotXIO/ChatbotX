import { DEFAULT_API_VERSION } from "../constants"
import { MessengerAPIException, rescue } from "../exception"
import {
  CHANNEL_ORDER_LOCALE,
  CHANNEL_ORDER_SHARES_EDGE,
  type ChannelOrderLookup,
} from "../lib/channel-order"
import {
  facebookCoexistGraphClient,
  facebookGraphClient,
} from "../lib/http-client"
import { type BucUsage, parseBucHeader } from "./usage"

/** A Messenger participant as returned by the Graph conversations edge. */
export type MessengerParticipant = {
  id: string
  name?: string
  email?: string
}

/** A conversation thread between the Page and one or more participants. */
export type MessengerConversation = {
  id: string
  participants?: { data?: MessengerParticipant[] }
  /** ISO timestamp of the latest activity in the thread. Used by coexist sync
   *  resume to filter conversations against the within-run frontier and the
   *  cross-run ceiling. */
  updated_time?: string
}

/**
 * Single attachment as returned by the Graph `attachments{...}` subfield on
 * `/conversations/<id>/messages`. Audio/video/file expose `file_url` at the
 * top level; images expose the URL via the nested `image_data.url`. Mime,
 * size, dimensions are best-effort — Graph omits them for older messages.
 */
export type MessengerHistoryAttachment = {
  id: string
  name?: string
  mime_type?: string
  size?: number
  image_data?: {
    url?: string
    preview_url?: string
    width?: number
    height?: number
  }
  video_data?: {
    url?: string
    preview_url?: string
    width?: number
    height?: number
  }
  file_url?: string
  /**
   * Page-sent structured message (button template): text title plus a list of
   * call-to-action buttons. Present on outgoing Page messages that were sent as
   * a generic/button template rather than plain text. No media URL — rendered
   * as text + buttons, not as a downloadable attachment.
   */
  generic_template?: {
    title?: string
    subtitle?: string
    cta?: Array<{
      title?: string
      type?: string
      url?: string
    }>
  }
}

/** A single message inside a conversation thread. */
export type MessengerHistoryMessage = {
  id: string
  message?: string
  from?: MessengerParticipant
  created_time?: string
  attachments?: { data?: MessengerHistoryAttachment[] }
  /** Only on a request made `withShares`. */
  shares?: ChannelOrderLookup["shares"]
}

type GraphPage<T> = {
  data?: T[]
  paging?: { cursors?: { after?: string }; next?: string }
}

type PaginatedResult<T> = {
  data: T[]
  after?: string
  bucUsage?: BucUsage | null
}

/** Graph code 1 (unknown error, also "reduce the amount of data") and 2 (service unavailable). */
const SHARES_REJECTED_CODES: readonly number[] = [1, 2]

/** Graph refused a request that asked for `shares`: ask again without it. */
export const isSharesRequestRejected = (error: unknown): boolean =>
  error instanceof MessengerAPIException &&
  SHARES_REJECTED_CODES.includes(Number(error.code))

const PAGE_LIMIT = 499
/** What a read that only needs the text, the author and the time asks for. */
const LIGHT_MESSAGE_FIELDS = "id,message,from,created_time"
const MESSAGE_MEDIA_FIELDS =
  "attachments{id,name,mime_type,size,image_data,video_data,file_url}"

const nextCursor = (
  paging: GraphPage<unknown>["paging"],
): string | undefined => (paging?.next ? paging.cursors?.after : undefined)

export const getMessageMediaUrls = (props: {
  graphMessageId: string
  accessToken: string
  version?: string
}): Promise<
  Array<{ sourceId: string; url: string; mimeType: string | null }>
> => {
  const { graphMessageId, accessToken, version = DEFAULT_API_VERSION } = props
  const endpoint = `${version}/${graphMessageId}`

  return rescue(endpoint, async () => {
    const response = await facebookGraphClient.get<{
      attachments?: { data?: MessengerHistoryAttachment[] }
    }>(endpoint, {
      headers: { Authorization: `Bearer ${accessToken}` },
      searchParams: { fields: MESSAGE_MEDIA_FIELDS },
    })

    return (response.attachments?.data ?? []).flatMap((attachment) => {
      const url =
        attachment.image_data?.url ??
        attachment.video_data?.url ??
        attachment.file_url
      // Require the provider id: hydration matches fresh media to stored
      // attachments by it, so an id-less entry cannot be paired anyway.
      return url && attachment.id
        ? [
            {
              sourceId: attachment.id,
              url,
              mimeType: attachment.mime_type ?? null,
            },
          ]
        : []
    })
  })
}

/**
 * Lists conversation threads for a Page, one Graph page at a time. The caller
 * paginates by passing `after` until it comes back `undefined`.
 */
export const listConversations = (props: {
  pageId: string
  accessToken: string
  version?: string
  after?: string
  /** A PSID: narrows the list to the Page's one thread with that user. */
  userId?: string
  /** Conversations per page (default: the sync's own page size). */
  limit?: number
}): Promise<PaginatedResult<MessengerConversation>> => {
  const {
    pageId,
    accessToken,
    version = DEFAULT_API_VERSION,
    after,
    userId,
    limit = PAGE_LIMIT,
  } = props
  const endpoint = `${version}/${pageId}/conversations`

  return rescue(endpoint, async () => {
    const { data: response, headers } =
      await facebookCoexistGraphClient.getWithHeaders<
        GraphPage<MessengerConversation>
      >(endpoint, {
        headers: { Authorization: `Bearer ${accessToken}` },
        searchParams: {
          fields: "id,participants,updated_time",
          platform: "MESSENGER",
          limit: String(limit),
          ...(after ? { after } : {}),
          ...(userId ? { user_id: userId } : {}),
        },
      })

    return {
      data: response.data ?? [],
      after: nextCursor(response.paging),
      bucUsage: parseBucHeader(headers.get("x-business-use-case-usage")),
    }
  })
}

/**
 * Lists messages inside one conversation thread, one Graph page at a time.
 */
export const listMessages = (props: {
  conversationId: string
  accessToken: string
  version?: string
  after?: string
  /** Also ask for each message's `shares`, in English, to recognise orders. */
  withShares?: boolean
  /** Only `id,message,from,created_time`: no attachments, nothing to store. */
  light?: boolean
}): Promise<PaginatedResult<MessengerHistoryMessage>> => {
  const {
    conversationId,
    accessToken,
    version = DEFAULT_API_VERSION,
    after,
    withShares = false,
    light = false,
  } = props
  const endpoint = `${version}/${conversationId}/messages`

  return rescue(endpoint, async () => {
    const { data: response, headers } =
      await facebookCoexistGraphClient.getWithHeaders<
        GraphPage<MessengerHistoryMessage>
      >(endpoint, {
        headers: { Authorization: `Bearer ${accessToken}` },
        searchParams: {
          fields: light
            ? LIGHT_MESSAGE_FIELDS
            : `id,message,from,created_time,attachments{id,name,mime_type,size,image_data,video_data,file_url,generic_template}${
                withShares ? `,${CHANNEL_ORDER_SHARES_EDGE}` : ""
              }`,
          ...(withShares ? { locale: CHANNEL_ORDER_LOCALE } : {}),
          limit: String(PAGE_LIMIT),
          ...(after ? { after } : {}),
        },
      })

    return {
      data: response.data ?? [],
      after: nextCursor(response.paging),
      bucUsage: parseBucHeader(headers.get("x-business-use-case-usage")),
    }
  })
}
