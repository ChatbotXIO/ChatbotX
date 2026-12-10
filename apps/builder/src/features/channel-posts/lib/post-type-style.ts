import type {
  ChannelPostContentType,
  ChannelPostLiveStatus,
} from "@chatbotx.io/database/partials"
import {
  ClapperboardIcon,
  FileTextIcon,
  ImageIcon,
  LayersIcon,
  type LucideIcon,
  RadioIcon,
  VideoIcon,
} from "lucide-react"
import type { PostTypeOption } from "./posts-search-params"

export type PostTypeTile = { icon: LucideIcon; tone: string }

/**
 * The soft tile beside each entry of the post-type filter and on a post's
 * thumbnail: a pale ground with the icon in the same hue. The grounds are
 * opaque, so the badge stays legible over a photo.
 */
export const POST_TYPE_TILES: Record<PostTypeOption, PostTypeTile> = {
  all: {
    icon: LayersIcon,
    tone: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  },
  liveNow: {
    icon: RadioIcon,
    tone: "bg-rose-100 text-rose-600 dark:bg-rose-950 dark:text-rose-300",
  },
  pastLive: {
    icon: VideoIcon,
    tone: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300",
  },
  photo: {
    icon: ImageIcon,
    tone: "bg-sky-100 text-sky-600 dark:bg-sky-950 dark:text-sky-300",
  },
  post: {
    icon: FileTextIcon,
    tone: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
  },
  video: {
    icon: ClapperboardIcon,
    tone: "bg-violet-100 text-violet-600 dark:bg-violet-950 dark:text-violet-300",
  },
}

/** The small badge on a post's thumbnail. */
export const CONTENT_TYPE_TILES: Record<ChannelPostContentType, PostTypeTile> =
  {
    audio: POST_TYPE_TILES.post,
    carousel: POST_TYPE_TILES.photo,
    link: POST_TYPE_TILES.post,
    live: POST_TYPE_TILES.liveNow,
    other: POST_TYPE_TILES.post,
    photo: POST_TYPE_TILES.photo,
    reel: POST_TYPE_TILES.video,
    story: POST_TYPE_TILES.photo,
    text: POST_TYPE_TILES.post,
    video: POST_TYPE_TILES.video,
  }

/** The i18n key (under `posts.`) of a post badge's label. */
type PostTileLabelKey =
  | `contentType.${ChannelPostContentType}`
  | "postType.pastLive"

/** A tile and the label key it stands for. */
type PostTileDisplay = { labelKey: PostTileLabelKey; tile: PostTypeTile }

/**
 * What a post's thumbnail badge shows, from its content type and live status.
 * A broadcast that is over reads "Past live", the same entry as the filter.
 */
type PostTileInput = {
  contentType: ChannelPostContentType | null
  liveStatus: ChannelPostLiveStatus | null
}

const PAST_LIVE_DISPLAY: PostTileDisplay = {
  labelKey: "postType.pastLive",
  tile: POST_TYPE_TILES.pastLive,
}

export const resolvePostTile = ({
  contentType,
  liveStatus,
}: PostTileInput): PostTileDisplay | undefined => {
  if (!contentType) {
    return
  }
  if (contentType === "live" && liveStatus === "ended") {
    return PAST_LIVE_DISPLAY
  }
  return {
    labelKey: `contentType.${contentType}`,
    tile: CONTENT_TYPE_TILES[contentType],
  }
}
