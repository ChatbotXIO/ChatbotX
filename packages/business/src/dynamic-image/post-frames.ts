import {
  DEFAULT_SLIDESHOW_VIDEO_ASPECT,
  SLIDESHOW_VIDEO_FRAMES,
  type SlideshowVideoAspect,
} from "@chatbotx.io/utils/post-video-format"
import {
  createCanvas,
  type Image,
  loadImage,
  type SKRSContext2D,
} from "@napi-rs/canvas"
import { imageSize } from "image-size"
import {
  FEED_IMAGE_MAX_PIXELS,
  FEED_IMAGE_MAX_SIDE_PIXELS,
} from "../net/safe-image"
import {
  ensureDynamicImageFontsRegistered,
  resolveDynamicImageFontFamily,
} from "./fonts"

/** A carousel slide: 4:5, the tallest shape every feed accepts. */
export const POST_SLIDE_WIDTH = 1080
export const POST_SLIDE_HEIGHT = 1350

type Frame = { height: number; width: number }
const SLIDE_FRAME: Frame = {
  height: POST_SLIDE_HEIGHT,
  width: POST_SLIDE_WIDTH,
}

const BAND_MARGIN = 72
const BAND_PADDING = 48
const BAND_BLUR_PX = 28
const BAND_TINT = "rgba(0, 0, 0, 0.45)"
const TEXT_COLOR = "#ffffff"
const WHITESPACE = /\s+/
/**
 * The vendored Roboto has no whole glyph for these (a vowel with both its hat
 * or breve and the dot below), so they would draw as an empty box; the letter
 * and its marks drawn apart look right.
 */
const MISSING_PRECOMPOSED = /[ẬẶỆỘậặệộ]/g

/**
 * One block of text on the band: its own size and weight, wrapped to at most
 * `maxLines`. Text that does not fit is drawn smaller, down to `minFontSize`.
 */
type BandParagraph = {
  fontSize: number
  lineHeight: number
  maxLines: number
  minFontSize: number
  text: string
  weight: 400 | 700
}

/** The paragraph's lines at the size they are drawn at. */
export type FittedBandParagraph = {
  fontSize: number
  lineHeight: number
  lines: string[]
}

/** How much smaller each try at fitting a paragraph is drawn. */
const FONT_SIZE_STEP = 2
/** Marks the end of a text that does not fit even at its smallest size. */
const ELLIPSIS = "…"

export const SCENE_PARAGRAPH = {
  fontSize: 64,
  lineHeight: 84,
  maxLines: 6,
  minFontSize: 40,
  weight: 700,
} as const
/** The 9:16 frame keeps the caption above the platforms' own buttons; the shorter frames need less room. */
const SCENE_BOTTOM_GAP: Record<SlideshowVideoAspect, number> = {
  "1:1": 96,
  "4:5": 96,
  "9:16": 160,
}
export const SLIDE_HEADLINE = {
  fontSize: 68,
  lineHeight: 88,
  maxLines: 3,
  minFontSize: 44,
  weight: 700,
} as const
export const SLIDE_BODY = {
  fontSize: 40,
  lineHeight: 56,
  maxLines: 4,
  minFontSize: 28,
  weight: 400,
} as const
const SLIDE_BOTTOM_GAP = 96
/** Space between the headline and the body on the band. */
const PARAGRAPH_GAP = 20
const COUNTER_FONT_SIZE = 36
const COUNTER_PADDING_X = 28
const COUNTER_HEIGHT = 68
const COUNTER_TINT = "rgba(0, 0, 0, 0.55)"

/** Draws the image scaled and centred so it covers the whole frame. */
const drawCover = (ctx: SKRSContext2D, image: Image, frame: Frame): void => {
  const scale = Math.max(frame.width / image.width, frame.height / image.height)
  const width = image.width * scale
  const height = image.height * scale
  ctx.drawImage(
    image,
    (frame.width - width) / 2,
    (frame.height - height) / 2,
    width,
    height,
  )
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/** Splits a word wider than `maxWidth` by grapheme (a Vietnamese letter with its marks stays whole). */
const breakWord = (
  ctx: SKRSContext2D,
  word: string,
  maxWidth: number,
): string[] => {
  const parts: string[] = []
  let part = ""
  for (const { segment } of graphemes.segment(word)) {
    if (part !== "" && ctx.measureText(part + segment).width > maxWidth) {
      parts.push(part)
      part = segment
    } else {
      part += segment
    }
  }
  return part === "" ? parts : [...parts, part]
}

/** Breaks `text` into lines no wider than `maxWidth` (the context's current font). */
const wrapLines = (
  ctx: SKRSContext2D,
  text: string,
  maxWidth: number,
): string[] => {
  const lines: string[] = []
  let line = ""
  for (const word of text.split(WHITESPACE).filter((part) => part !== "")) {
    const candidate = line === "" ? word : `${line} ${word}`
    if (ctx.measureText(candidate).width <= maxWidth) {
      line = candidate
      continue
    }
    if (line !== "") {
      lines.push(line)
    }
    // A word wider than a line (a URL, a hashtag) is broken inside it.
    const pieces =
      ctx.measureText(word).width > maxWidth
        ? breakWord(ctx, word, maxWidth)
        : [word]
    lines.push(...pieces.slice(0, -1))
    line = pieces.at(-1) ?? ""
  }
  if (line !== "") {
    lines.push(line)
  }
  return lines
}

const fontOf = (
  paragraph: Pick<BandParagraph, "fontSize" | "weight">,
): string =>
  `${paragraph.weight} ${paragraph.fontSize}px ${resolveDynamicImageFontFamily("roboto")}`

/** The widest line of text a frame of `frameWidth` px draws on its band. */
export const bandTextWidth = (frameWidth: number): number =>
  frameWidth - 2 * (BAND_MARGIN + BAND_PADDING)

/** `line` shortened by graphemes until it ends with "…" within `maxWidth` (the context's current font). */
const withEllipsis = (
  ctx: SKRSContext2D,
  line: string,
  maxWidth: number,
): string => {
  const kept = Array.from(graphemes.segment(line), ({ segment }) => segment)
  while (
    kept.length > 0 &&
    ctx.measureText(`${kept.join("").trimEnd()}${ELLIPSIS}`).width > maxWidth
  ) {
    kept.pop()
  }
  return `${kept.join("").trimEnd()}${ELLIPSIS}`
}

/**
 * Wraps the paragraph at its size, or smaller (by `FONT_SIZE_STEP`, the line
 * height kept in proportion) until it fits in `maxLines`. Only text that does
 * not fit even at `minFontSize` is cut, and its last line ends with "…" so the
 * cut shows. Leaves the context's font set to the returned size.
 */
export const fitBandParagraph = (
  ctx: SKRSContext2D,
  paragraph: BandParagraph,
  maxWidth: number,
): FittedBandParagraph => {
  const text = paragraph.text.replace(MISSING_PRECOMPOSED, (letter) =>
    letter.normalize("NFD"),
  )
  for (
    let fontSize = paragraph.fontSize;
    ;
    fontSize = Math.max(paragraph.minFontSize, fontSize - FONT_SIZE_STEP)
  ) {
    ctx.font = fontOf({ fontSize, weight: paragraph.weight })
    const lines = wrapLines(ctx, text, maxWidth)
    const lineHeight = Math.round(
      (paragraph.lineHeight * fontSize) / paragraph.fontSize,
    )
    if (lines.length <= paragraph.maxLines) {
      return { fontSize, lineHeight, lines }
    }
    if (fontSize <= paragraph.minFontSize) {
      const kept = lines.slice(0, paragraph.maxLines)
      const last = kept.at(-1) ?? ""
      return {
        fontSize,
        lineHeight,
        lines: [...kept.slice(0, -1), withEllipsis(ctx, last, maxWidth)],
      }
    }
  }
}

/**
 * Draws the paragraphs centred on a blurred, darkened band over the bottom of
 * the frame, so they stay readable on any picture. The one text-drawing
 * function the scene frames and the carousel slides share.
 */
const drawBandedText = (props: {
  bottomGap: number
  ctx: SKRSContext2D
  frame: Frame
  image: Image
  paragraphs: readonly BandParagraph[]
}): void => {
  const { ctx, frame } = props
  ensureDynamicImageFontsRegistered()
  const textWidth = bandTextWidth(frame.width)
  const blocks = props.paragraphs
    .map((paragraph) => ({
      fitted: fitBandParagraph(ctx, paragraph, textWidth),
      weight: paragraph.weight,
    }))
    .filter((block) => block.fitted.lines.length > 0)
  if (blocks.length === 0) {
    return
  }
  const textHeight =
    blocks.reduce(
      (sum, { fitted }) => sum + fitted.lines.length * fitted.lineHeight,
      0,
    ) +
    PARAGRAPH_GAP * (blocks.length - 1)
  const bandHeight = textHeight + 2 * BAND_PADDING
  const bandTop = frame.height - props.bottomGap - bandHeight
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(
    BAND_MARGIN,
    bandTop,
    frame.width - 2 * BAND_MARGIN,
    bandHeight,
    36,
  )
  ctx.clip()
  ctx.filter = `blur(${BAND_BLUR_PX}px)`
  drawCover(ctx, props.image, frame)
  ctx.filter = "none"
  ctx.fillStyle = BAND_TINT
  ctx.fillRect(0, bandTop, frame.width, bandHeight)
  ctx.restore()
  ctx.fillStyle = TEXT_COLOR
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  let top = bandTop + BAND_PADDING
  for (const { fitted, weight } of blocks) {
    const { fontSize, lineHeight, lines } = fitted
    ctx.font = fontOf({ fontSize, weight })
    for (const [index, line] of lines.entries()) {
      ctx.fillText(
        line,
        frame.width / 2,
        top + lineHeight * index + lineHeight / 2,
      )
    }
    top += lines.length * lineHeight + PARAGRAPH_GAP
  }
}

/** Decodes a picture after its header was checked, and draws it over a fresh canvas. */
async function startCanvas(
  bytes: Buffer,
  frame: Frame,
): Promise<{ ctx: SKRSContext2D; image: Image; toPng: () => Buffer }> {
  // The header is read first: a small file may declare a huge picture, and
  // decoding it would allocate gigabytes. The same limits as feed images.
  const { height = 0, width = 0 } = imageSize(bytes)
  if (
    !(width > 0 && height > 0) ||
    width > FEED_IMAGE_MAX_SIDE_PIXELS ||
    height > FEED_IMAGE_MAX_SIDE_PIXELS ||
    width * height > FEED_IMAGE_MAX_PIXELS
  ) {
    throw new Error(`Scene image of ${width}x${height} px is too large`)
  }
  const image = await loadImage(bytes)
  const canvas = createCanvas(frame.width, frame.height)
  const ctx = canvas.getContext("2d")
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = "high"
  drawCover(ctx, image, frame)
  return { ctx, image, toPng: () => canvas.toBuffer("image/png") }
}

/**
 * One scene of a slideshow video: the picture covers the frame of its
 * `aspect` (1080x1920 by default) and the sentence sits at the bottom on a
 * blurred band, unless `caption` is false (the picture alone). PNG bytes.
 */
export async function renderSceneFrame(props: {
  aspect?: SlideshowVideoAspect
  caption?: boolean
  image: Buffer
  text: string
}): Promise<Buffer> {
  const aspect = props.aspect ?? DEFAULT_SLIDESHOW_VIDEO_ASPECT
  const frame = SLIDESHOW_VIDEO_FRAMES[aspect]
  const { ctx, image, toPng } = await startCanvas(props.image, frame)
  if (props.caption !== false) {
    drawBandedText({
      bottomGap: SCENE_BOTTOM_GAP[aspect],
      ctx,
      frame,
      image,
      paragraphs: [{ ...SCENE_PARAGRAPH, text: props.text }],
    })
  }
  return toPng()
}

/** The "2/5" badge in the top-right corner. */
const drawSlideCounter = (ctx: SKRSContext2D, label: string): void => {
  ctx.font = `700 ${COUNTER_FONT_SIZE}px ${resolveDynamicImageFontFamily("roboto")}`
  const width = ctx.measureText(label).width + 2 * COUNTER_PADDING_X
  const left = SLIDE_FRAME.width - BAND_MARGIN - width
  ctx.fillStyle = COUNTER_TINT
  ctx.beginPath()
  ctx.roundRect(left, BAND_MARGIN, width, COUNTER_HEIGHT, COUNTER_HEIGHT / 2)
  ctx.fill()
  ctx.fillStyle = TEXT_COLOR
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  ctx.fillText(label, left + width / 2, BAND_MARGIN + COUNTER_HEIGHT / 2)
}

/**
 * One slide of a carousel: the picture covers the 1080x1350 frame, the
 * headline (and the body, when there is one) sit at the bottom on a blurred
 * band, and the slide number ("2/5") is in the top-right corner. PNG bytes.
 */
export async function renderSlide(props: {
  image: Buffer
  index: number
  slide: { body: string | null; headline: string }
  total: number
}): Promise<Buffer> {
  const { ctx, image, toPng } = await startCanvas(props.image, SLIDE_FRAME)
  drawBandedText({
    bottomGap: SLIDE_BOTTOM_GAP,
    ctx,
    frame: SLIDE_FRAME,
    image,
    paragraphs: [
      { ...SLIDE_HEADLINE, text: props.slide.headline },
      { ...SLIDE_BODY, text: props.slide.body ?? "" },
    ],
  })
  drawSlideCounter(ctx, `${props.index + 1}/${props.total}`)
  return toPng()
}
