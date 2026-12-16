import {
  SLIDESHOW_VIDEO_FRAMES,
  slideshowVideoAspects,
} from "@chatbotx.io/utils/post-video-format"
import { createCanvas, loadImage, type SKRSContext2D } from "@napi-rs/canvas"
import { describe, expect, test } from "vitest"
import {
  ensureDynamicImageFontsRegistered,
  resolveDynamicImageFontFamily,
} from "../src/dynamic-image/fonts"
import {
  bandTextWidth,
  fitBandParagraph,
  POST_SLIDE_WIDTH,
  renderSceneFrame,
  SCENE_PARAGRAPH,
  SLIDE_BODY,
  SLIDE_HEADLINE,
} from "../src/dynamic-image/post-frames"

const { height: POST_FRAME_HEIGHT, width: POST_FRAME_WIDTH } =
  SLIDESHOW_VIDEO_FRAMES["9:16"]

/** A flat colour photo, as a library file would arrive. */
const photo = (width: number, height: number, color: string): Buffer => {
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext("2d")
  ctx.fillStyle = color
  ctx.fillRect(0, 0, width, height)
  return canvas.toBuffer("image/jpeg")
}

const pixelsOf = async (png: Buffer) => {
  const image = await loadImage(png)
  const canvas = createCanvas(image.width, image.height)
  const ctx = canvas.getContext("2d")
  ctx.drawImage(image, 0, 0)
  return { ctx, height: image.height, width: image.width }
}

const countBrightPixels = (
  ctx: SKRSContext2D,
  area: { x: number; y: number; width: number; height: number },
): number => {
  const { data } = ctx.getImageData(area.x, area.y, area.width, area.height)
  let bright = 0
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] > 200 && data[i + 1] > 200 && data[i + 2] > 200) {
      bright += 1
    }
  }
  return bright
}

describe("renderSceneFrame", () => {
  test("is exactly 1080x1920 whatever the photo's shape", async () => {
    for (const [width, height] of [
      [800, 800],
      [1600, 900],
      [300, 900],
    ]) {
      const frame = await renderSceneFrame({
        image: photo(width, height, "#c0392b"),
        text: "Hello",
      })
      const { width: w, height: h } = await pixelsOf(frame)
      expect([w, h]).toEqual([POST_FRAME_WIDTH, POST_FRAME_HEIGHT])
    }
  })

  test.each(
    slideshowVideoAspects,
  )("renders the %s frame size", async (aspect) => {
    const frame = await renderSceneFrame({
      aspect,
      image: photo(1200, 900, "#c0392b"),
      text: "Hello",
    })
    const { width, height } = await pixelsOf(frame)
    expect({ height, width }).toEqual(SLIDESHOW_VIDEO_FRAMES[aspect])
  })

  test("every Vietnamese base letter has a glyph (no empty box)", () => {
    ensureDynamicImageFontsRegistered()
    const ctx = createCanvas(10, 10).getContext("2d")
    ctx.font = `700 64px ${resolveDynamicImageFontFamily("roboto")}`
    // A private-use character has no glyph anywhere: it draws the empty box.
    const box = ctx.measureText("\uE000").width

    for (const letter of "đĐăĂơƠưƯâÂêÊôÔ") {
      expect(ctx.measureText(letter).width, letter).not.toBe(box)
    }
  })

  test("caption: false leaves the picture without the band", async () => {
    const image = photo(1200, 900, "#c0392b")
    const clean = await renderSceneFrame({
      caption: false,
      image,
      text: "Hello",
    })
    const captioned = await renderSceneFrame({ image, text: "Hello" })
    expect(clean.equals(captioned)).toBe(false)
    const { ctx } = await pixelsOf(clean)
    expect(
      countBrightPixels(ctx, {
        height: 600,
        width: POST_FRAME_WIDTH,
        x: 0,
        y: POST_FRAME_HEIGHT - 700,
      }),
    ).toBe(0)
  })

  test("draws a Vietnamese sentence with diacritics (the font is registered)", async () => {
    const dark = photo(800, 800, "#101010")
    const empty = await pixelsOf(
      await renderSceneFrame({ image: dark, text: "" }),
    )
    const drawn = await pixelsOf(
      await renderSceneFrame({ image: dark, text: "Mặn mặn, béo béo" }),
    )
    const bottom = {
      x: 0,
      y: POST_FRAME_HEIGHT - 700,
      width: POST_FRAME_WIDTH,
      height: 700,
    }

    expect(countBrightPixels(empty.ctx, bottom)).toBe(0)
    expect(countBrightPixels(drawn.ctx, bottom)).toBeGreaterThan(500)
  })

  test("a long sentence wraps: nothing is drawn beyond the side margins", async () => {
    const dark = photo(800, 800, "#101010")
    const { ctx } = await pixelsOf(
      await renderSceneFrame({
        image: dark,
        text: "Cà phê muối béo mặn thơm nức mũi cho buổi sáng đầy năng lượng của bạn và cả nhà hôm nay",
      }),
    )
    const margin = 72
    const strip = (x: number) => ({
      x,
      y: 0,
      width: margin,
      height: POST_FRAME_HEIGHT,
    })

    expect(countBrightPixels(ctx, strip(0))).toBe(0)
    expect(countBrightPixels(ctx, strip(POST_FRAME_WIDTH - margin))).toBe(0)
    expect(
      countBrightPixels(ctx, {
        x: margin,
        y: POST_FRAME_HEIGHT - 700,
        width: POST_FRAME_WIDTH - 2 * margin,
        height: 700,
      }),
    ).toBeGreaterThan(1000)
  })

  test("a 120-character token with no space is broken inside the word and stays within the margins", async () => {
    const dark = photo(800, 800, "#101010")
    const { ctx } = await pixelsOf(
      await renderSceneFrame({
        image: dark,
        text: `https://example.com/${"a".repeat(100)}`,
      }),
    )
    const margin = 72
    const strip = (x: number) => ({
      x,
      y: 0,
      width: margin,
      height: POST_FRAME_HEIGHT,
    })

    expect(countBrightPixels(ctx, strip(0))).toBe(0)
    expect(countBrightPixels(ctx, strip(POST_FRAME_WIDTH - margin))).toBe(0)
  })

  test("a picture that declares too many pixels is refused before it is decoded", async () => {
    // A 1x1 PNG whose header (IHDR) claims 20000x20000: tiny file, huge picture.
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    )
    png.writeUInt32BE(20_000, 16)
    png.writeUInt32BE(20_000, 20)

    await expect(renderSceneFrame({ image: png, text: "x" })).rejects.toThrow(
      "too large",
    )
  })
})

describe("fitBandParagraph", () => {
  const fitText = (
    paragraph: typeof SCENE_PARAGRAPH | typeof SLIDE_HEADLINE,
    text: string,
    frameWidth: number,
  ) => {
    ensureDynamicImageFontsRegistered()
    const ctx = createCanvas(10, 10).getContext("2d")
    return fitBandParagraph(
      ctx,
      { ...paragraph, text },
      bandTextWidth(frameWidth),
    )
  }
  /** Every character is drawn, or the text is cut at the smallest size with a visible "…". */
  const expectKeptOrMarked = (
    fitted: ReturnType<typeof fitText>,
    paragraph: typeof SCENE_PARAGRAPH | typeof SLIDE_HEADLINE,
    text: string,
  ) => {
    expect(fitted.lines.length).toBeLessThanOrEqual(paragraph.maxLines)
    const drawn = fitted.lines.join("")
    if (drawn === text) {
      return
    }
    expect(fitted.fontSize).toBe(paragraph.minFontSize)
    expect(drawn.endsWith("…")).toBe(true)
  }

  test("a 60-character headline of W is drawn smaller, never silently cut", () => {
    const text = "W".repeat(60)
    const fitted = fitText(SLIDE_HEADLINE, text, POST_SLIDE_WIDTH)
    expect(fitted.fontSize).toBeLessThan(SLIDE_HEADLINE.fontSize)
    expect(fitted.lineHeight).toBeLessThan(SLIDE_HEADLINE.lineHeight)
    expectKeptOrMarked(fitted, SLIDE_HEADLINE, text)
  })

  test("a 120-character caption of W is drawn smaller, never silently cut", () => {
    const text = "W".repeat(120)
    const fitted = fitText(SCENE_PARAGRAPH, text, POST_FRAME_WIDTH)
    expect(fitted.fontSize).toBeLessThan(SCENE_PARAGRAPH.fontSize)
    expectKeptOrMarked(fitted, SCENE_PARAGRAPH, text)
  })

  test("text too long even at the smallest size ends with an ellipsis", () => {
    const fitted = fitText(SLIDE_HEADLINE, "W".repeat(400), POST_SLIDE_WIDTH)
    expect(fitted.fontSize).toBe(SLIDE_HEADLINE.minFontSize)
    expect(fitted.lines).toHaveLength(SLIDE_HEADLINE.maxLines)
    expect(fitted.lines.at(-1)?.endsWith("…")).toBe(true)
  })

  test("a normal sentence keeps its original size", () => {
    const text = "Cà phê muối béo mặn cho buổi sáng"
    for (const paragraph of [SCENE_PARAGRAPH, SLIDE_HEADLINE, SLIDE_BODY]) {
      const fitted = fitText(paragraph, text, POST_SLIDE_WIDTH)
      expect(fitted).toMatchObject({
        fontSize: paragraph.fontSize,
        lineHeight: paragraph.lineHeight,
      })
      expect(fitted.lines.join(" ").normalize("NFC")).toBe(text)
    }
  })
})
