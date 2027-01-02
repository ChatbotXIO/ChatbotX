import type { AdCreative } from "@chatbotx.io/integration-facebook-ads"
import type { AdsCreative } from "./schema"

/** What a creative card shows of the creative itself. */
export type CreativeContent = Pick<
  AdsCreative,
  "format" | "text" | "title" | "thumbnailUrl" | "videoId" | "assetCounts"
>

/** A card for a creative whose content was not read. */
export const NO_CREATIVE_CONTENT: CreativeContent = {
  format: "unknown",
  text: null,
  title: null,
  thumbnailUrl: null,
  videoId: null,
  assetCounts: null,
}

const firstOf = (...values: (string | undefined)[]): string | null =>
  values.find((value) => value !== undefined && value.trim() !== "") ?? null

/** Only https images are shown (Meta's are; anything else is dropped rather than loaded). */
const httpsUrlOf = (value: string | null): string | null =>
  value?.startsWith("https://") ? value : null

/**
 * The content of a creative as Meta returns it. The format is the first that
 * applies of: `dynamic` (an asset feed), `carousel` (child attachments),
 * `video`, `image`, `text`, else `unknown`. The image shown is the full image
 * when Meta gives one, else the story's picture, else the thumbnail (which can
 * be tiny for share posts: that is normal). Text is the body, else the
 * story's message; the title is the title, else the story's name.
 */
export function extractCreativeContent(creative: AdCreative): CreativeContent {
  const story = creative.object_story_spec
  const link = story?.link_data
  const photo = story?.photo_data
  const video = story?.video_data
  const feed = creative.asset_feed_spec
  const children = link?.child_attachments ?? []
  const text = firstOf(
    creative.body,
    link?.message,
    video?.message,
    photo?.caption,
    story?.text_data?.message,
    ...(feed?.bodies ?? []).map((body) => body.text),
  )
  const title = firstOf(
    creative.title,
    link?.name,
    video?.title,
    ...(feed?.titles ?? []).map((item) => item.text),
  )
  const videoId = firstOf(
    creative.video_id,
    video?.video_id,
    ...(feed?.videos ?? []).map((item) => item.video_id),
    ...children.map((child) => child.video_id),
  )
  const imageOf = (...candidates: (string | undefined)[]) =>
    httpsUrlOf(firstOf(...candidates, creative.thumbnail_url))
  const base = { text, title, videoId }

  if (feed) {
    return {
      ...base,
      format: "dynamic",
      thumbnailUrl: imageOf(
        creative.image_url,
        ...(feed.images ?? []).map((image) => image.url),
        ...(feed.videos ?? []).map((item) => item.thumbnail_url),
      ),
      assetCounts: {
        images: feed.images?.length ?? 0,
        videos: feed.videos?.length ?? 0,
        bodies: feed.bodies?.length ?? 0,
        titles: feed.titles?.length ?? 0,
      },
    }
  }
  if (children.length > 0) {
    return {
      ...base,
      format: "carousel",
      thumbnailUrl: imageOf(
        creative.image_url,
        ...children.map((child) => child.picture),
      ),
      assetCounts: null,
    }
  }
  const hasVideo = videoId !== null || video !== undefined
  const thumbnailUrl = imageOf(
    creative.image_url,
    link?.picture,
    photo?.url,
    video?.image_url,
  )
  // An image we can show (even Meta's tiny thumbnail of a share post) or an image asset the story names.
  const isImage =
    thumbnailUrl !== null ||
    photo !== undefined ||
    link?.image_hash !== undefined
  const format = (() => {
    if (hasVideo) {
      return "video"
    }
    if (isImage) {
      return "image"
    }
    return text === null && title === null ? "unknown" : "text"
  })()
  return { ...base, format, thumbnailUrl, assetCounts: null }
}
