/** The shapes of a slideshow video: vertical (default), square and the Instagram feed's 4:5. */
export const slideshowVideoAspects = ["9:16", "1:1", "4:5"] as const

export type SlideshowVideoAspect = (typeof slideshowVideoAspects)[number]

export const DEFAULT_SLIDESHOW_VIDEO_ASPECT: SlideshowVideoAspect = "9:16"

export const SLIDESHOW_VIDEO_FRAMES: Record<
  SlideshowVideoAspect,
  { height: number; width: number }
> = {
  "1:1": { height: 1080, width: 1080 },
  "4:5": { height: 1350, width: 1080 },
  "9:16": { height: 1920, width: 1080 },
}
