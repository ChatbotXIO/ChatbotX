import { randomBytes } from "node:crypto"
import sharp from "sharp"
import { describe, expect, test } from "vitest"
import { normalizeImageBytes } from "../src/media-normalize/normalize-image"

// Real sharp on generated pictures.
const noisePng = (width: number, height: number, alpha = false) =>
  sharp(randomBytes(width * height * (alpha ? 4 : 3)), {
    raw: { channels: alpha ? 4 : 3, height, width },
  })
    .png()
    .toBuffer()

describe("normalizeImageBytes", () => {
  test("a PNG over 1 MB becomes a JPEG under 4 MB", async () => {
    const png = await noisePng(800, 600)
    expect(png.length).toBeGreaterThan(1024 * 1024)

    const result = await normalizeImageBytes({
      bytes: png,
      mimeType: "image/png",
    })

    expect(result.action).toBe("converted")
    if (result.action !== "converted") {
      return
    }
    const meta = await sharp(result.bytes).metadata()
    expect(meta.format).toBe("jpeg")
    expect(result.mimeType).toBe("image/jpeg")
    expect(result.bytes.length).toBeLessThanOrEqual(4 * 1024 * 1024)
  })

  test("an image wider than 1440 is scaled down, never up", async () => {
    const wide = await sharp({
      create: { background: "#3366cc", channels: 3, height: 1000, width: 2400 },
    })
      .jpeg()
      .toBuffer()

    const result = await normalizeImageBytes({
      bytes: wide,
      mimeType: "image/jpeg",
    })

    expect(result).toMatchObject({
      action: "converted",
      height: 600,
      width: 1440,
    })
  })

  test.each([
    ["a story-sized picture", 1080, 1920, { action: "keep" }],
    ["a tall phone photo", 3000, 4000, { height: 1920, width: 1440 }],
    ["a tall phone screenshot", 1440, 3200, { height: 1920, width: 864 }],
    ["a landscape phone photo", 4000, 3000, { height: 1080, width: 1440 }],
  ])("%s keeps the height a portrait post can show", async (_name, width, height, expected) => {
    const bytes = await sharp({
      create: { background: "#3366cc", channels: 3, height, width },
    })
      .jpeg()
      .toBuffer()

    expect(
      await normalizeImageBytes({ bytes, mimeType: "image/jpeg" }),
    ).toMatchObject(expected)
  })

  test("a kept photo taken sideways is measured as it is shown", async () => {
    const sideways = await sharp({
      create: { background: "#fff", channels: 3, height: 400, width: 300 },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()

    expect(
      await normalizeImageBytes({ bytes: sideways, mimeType: "image/jpeg" }),
    ).toEqual({ action: "keep", height: 300, width: 400 })
  })

  test("a small JPEG is kept untouched", async () => {
    const small = await sharp({
      create: { background: "#fff", channels: 3, height: 300, width: 400 },
    })
      .jpeg()
      .toBuffer()

    expect(
      await normalizeImageBytes({ bytes: small, mimeType: "image/jpeg" }),
    ).toEqual({ action: "keep", height: 300, width: 400 })
  })

  test("a wide PNG with real transparency stays a PNG", async () => {
    const transparent = await sharp({
      create: {
        background: { alpha: 0.4, b: 0, g: 0, r: 200 },
        channels: 4,
        height: 500,
        width: 2000,
      },
    })
      .png()
      .toBuffer()

    const result = await normalizeImageBytes({
      bytes: transparent,
      mimeType: "image/png",
    })

    expect(result).toMatchObject({
      action: "converted",
      mimeType: "image/png",
      width: 1440,
    })
  })

  test("bytes that are not an image are refused", async () => {
    expect(
      await normalizeImageBytes({
        bytes: Buffer.from("not an image"),
        mimeType: "image/png",
      }),
    ).toEqual({ action: "refuse" })
  })

  test("an animated GIF is kept, never flattened", async () => {
    const frames = await sharp(
      Buffer.concat([
        Buffer.alloc(40 * 40 * 3 * 1, 10),
        Buffer.alloc(40 * 40 * 3 * 1, 200),
      ]),
      { raw: { channels: 3, height: 80, pageHeight: 40, width: 40 } },
    )
      .gif({ loop: 0 })
      .toBuffer()

    const result = await normalizeImageBytes({
      bytes: frames,
      mimeType: "image/gif",
    })

    expect(result.action).toBe("keep")
  })
})
