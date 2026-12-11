import { createCanvas, loadImage, type SKRSContext2D } from "@napi-rs/canvas"
import { describe, expect, test } from "vitest"
import {
  POST_SLIDE_HEIGHT,
  POST_SLIDE_WIDTH,
  renderSlide,
} from "../src/dynamic-image/post-frames"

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

const dark = photo(800, 800, "#101010")
const slide = (headline: string, body: string | null = null) => ({
  body,
  headline,
})
const draw = (headline: string, extra: { body?: string | null } = {}) =>
  renderSlide({
    image: dark,
    index: 1,
    slide: slide(headline, extra.body ?? null),
    total: 5,
  })

const BOTTOM = {
  x: 0,
  y: POST_SLIDE_HEIGHT - 700,
  width: POST_SLIDE_WIDTH,
  height: 700,
}
const MARGIN = 72

describe("renderSlide", () => {
  test("is exactly 1080x1350 whatever the photo's shape", async () => {
    for (const [width, height] of [
      [800, 800],
      [1600, 900],
      [300, 900],
    ]) {
      const png = await renderSlide({
        image: photo(width, height, "#c0392b"),
        index: 0,
        slide: slide("Hello"),
        total: 4,
      })
      const size = await pixelsOf(png)
      expect([size.width, size.height]).toEqual([
        POST_SLIDE_WIDTH,
        POST_SLIDE_HEIGHT,
      ])
    }
  })

  test("draws a Vietnamese headline with diacritics (the font is registered)", async () => {
    const empty = await pixelsOf(await draw(""))
    const drawn = await pixelsOf(await draw("Mặn mặn, béo béo"))

    expect(countBrightPixels(empty.ctx, BOTTOM)).toBe(0)
    expect(countBrightPixels(drawn.ctx, BOTTOM)).toBeGreaterThan(500)
  })

  test("the body is drawn under the headline when there is one", async () => {
    const headlineOnly = await pixelsOf(await draw("Tiêu đề"))
    const withBody = await pixelsOf(
      await draw("Tiêu đề", { body: "Một dòng mô tả ngắn cho trang này" }),
    )

    expect(countBrightPixels(withBody.ctx, BOTTOM)).toBeGreaterThan(
      countBrightPixels(headlineOnly.ctx, BOTTOM),
    )
  })

  test("a 60-character headline wraps and nothing is drawn beyond the side margins", async () => {
    const { ctx } = await pixelsOf(
      await draw(
        "Cà phê muối béo mặn thơm nức mũi cho buổi sáng đầy năng lượng",
      ),
    )
    const strip = (x: number) => ({
      x,
      y: POST_SLIDE_HEIGHT - 700,
      width: MARGIN,
      height: 700,
    })

    expect(countBrightPixels(ctx, strip(0))).toBe(0)
    expect(countBrightPixels(ctx, strip(POST_SLIDE_WIDTH - MARGIN))).toBe(0)
    expect(
      countBrightPixels(ctx, {
        x: MARGIN,
        y: POST_SLIDE_HEIGHT - 700,
        width: POST_SLIDE_WIDTH - 2 * MARGIN,
        height: 700,
      }),
    ).toBeGreaterThan(1000)
  })

  test("the slide number sits in the top-right corner, and changes with the slide", async () => {
    const corner = {
      x: POST_SLIDE_WIDTH - 300,
      y: 0,
      width: 300,
      height: 200,
    }
    const second = await pixelsOf(
      await renderSlide({ image: dark, index: 1, slide: slide(""), total: 5 }),
    )
    const eightSlides = await pixelsOf(
      await renderSlide({ image: dark, index: 0, slide: slide(""), total: 8 }),
    )

    expect(countBrightPixels(second.ctx, corner)).toBeGreaterThan(100)
    expect(second.ctx.getImageData(0, 0, 1080, 200).data).not.toEqual(
      eightSlides.ctx.getImageData(0, 0, 1080, 200).data,
    )
  })

  test("a picture that declares too many pixels is refused before it is decoded", async () => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    )
    png.writeUInt32BE(20_000, 16)
    png.writeUInt32BE(20_000, 20)

    await expect(
      renderSlide({ image: png, index: 0, slide: slide("x"), total: 2 }),
    ).rejects.toThrow("too large")
  })
})
