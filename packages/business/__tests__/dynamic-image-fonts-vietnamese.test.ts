import { createCanvas } from "@napi-rs/canvas"
import { describe, expect, it } from "vitest"
import {
  ensureDynamicImageFontsRegistered,
  resolveDynamicImageFontFamily,
} from "../src/dynamic-image/fonts"
import { renderStaticLayer } from "../src/dynamic-image/render"

// Code points a Vietnamese sentence needs that sit outside plain latin:
// Ă ă Đ đ Ơ ơ Ư ư and the precomposed U+1EA0–1EF9 block (ạ ậ ặ ệ ộ ...).
const VIETNAMESE_CODE_POINTS = [
  0x1_02,
  0x1_03,
  0x1_10,
  0x1_11,
  0x1_a0,
  0x1_a1,
  0x1_af,
  0x1_b0,
  ...Array.from({ length: 0x1e_fa - 0x1e_a0 }, (_, index) => 0x1e_a0 + index),
]

const FAMILIES = ["arial", "serif", "roboto", "greatVibes"] as const
const STYLES = ["400", "700", "italic 400"] as const
const UNASSIGNED = String.fromCodePoint(0x3_78)

function renderGlyph(font: string, glyph: string): string {
  const canvas = createCanvas(96, 96)
  const ctx = canvas.getContext("2d")
  ctx.font = font
  ctx.fillStyle = "#000"
  ctx.fillText(glyph, 8, 70)
  return canvas.toBuffer("image/png").toString("base64")
}

describe("a text element", () => {
  it("is drawn in the font it names, each family its own", async () => {
    const drawn = await Promise.all(
      (["arial", "serif", "greatVibes"] as const).map(async (fontFamily) => {
        const image = await renderStaticLayer({
          elements: [
            {
              align: "left",
              bold: false,
              color: "#000000",
              fontFamily,
              fontSize: 48,
              height: 80,
              id: "title",
              italic: false,
              text: "Hamburg",
              type: "text",
              uppercase: false,
              width: 300,
              x: 0,
              y: 0,
            },
          ],
          height: 80,
          width: 300,
        })
        return image.toString("base64")
      }),
    )

    expect(new Set(drawn).size).toBe(3)
  })
})

describe("dynamic image fonts — Vietnamese coverage", () => {
  ensureDynamicImageFontsRegistered()

  for (const family of FAMILIES) {
    for (const style of STYLES) {
      it(`${family} ${style} draws every Vietnamese glyph, not an empty box`, () => {
        const font = `${style} 64px ${resolveDynamicImageFontFamily(family)}`
        const blank = renderGlyph(font, " ")
        const tofu = renderGlyph(font, UNASSIGNED)
        const broken = VIETNAMESE_CODE_POINTS.filter((codePoint) => {
          const drawn = renderGlyph(font, String.fromCodePoint(codePoint))
          return drawn === blank || drawn === tofu
        }).map((codePoint) => codePoint.toString(16))
        expect(broken).toEqual([])
      })
    }
  }
})
