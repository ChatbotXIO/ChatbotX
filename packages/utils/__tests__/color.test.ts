import { describe, expect, test } from "vitest"
import {
  HEX_COLOR_PATTERN,
  hexColorSchema,
  READABLE_TEXT_DARK,
  READABLE_TEXT_LIGHT,
  readableTextColor,
  solidTagBadgeStyle,
  TAG_GRID_NEUTRAL_COLOR,
  TAG_PRESET_COLORS,
  tagGridCellStyle,
} from "../src/color"

describe("hexColorSchema", () => {
  test.each([
    "#1A2B3C",
    "#1a2b3c",
    "#000000",
    "#FfFfFf",
  ])("accepts %s", (value) => {
    expect(hexColorSchema.safeParse(value).success).toBe(true)
  })

  test.each([
    "#1A2B3C4D",
    "#fff",
    "1A2B3C",
    "#GGGGGG",
    "red",
    "",
    "#1A2B3C ",
    "rgb(0,0,0)",
  ])("rejects %j", (value) => {
    expect(hexColorSchema.safeParse(value).success).toBe(false)
  })

  test("nullable().optional() distinguishes omitted from null", () => {
    const schema = hexColorSchema.nullable().optional()
    expect(schema.parse(undefined)).toBeUndefined()
    expect(schema.parse(null)).toBeNull()
    expect(schema.parse("#abcdef")).toBe("#ABCDEF")
  })

  test("normalizes to upper case", () => {
    expect(hexColorSchema.parse("#1a2b3c")).toBe("#1A2B3C")
    expect(hexColorSchema.parse("#1A2B3C")).toBe("#1A2B3C")
  })

  test("pattern is anchored", () => {
    expect(HEX_COLOR_PATTERN.test("x#123456")).toBe(false)
  })
})

describe("readableTextColor", () => {
  test("light text on dark backgrounds", () => {
    expect(readableTextColor("#000000")).toBe(READABLE_TEXT_LIGHT)
    expect(readableTextColor("#1e3a8a")).toBe(READABLE_TEXT_LIGHT)
  })

  test("dark text on light backgrounds", () => {
    expect(readableTextColor("#ffffff")).toBe(READABLE_TEXT_DARK)
    expect(readableTextColor("#FDE68A")).toBe(READABLE_TEXT_DARK)
  })

  test("uses real contrast against the two text colors near the old 0.179 cutoff", () => {
    // Luminance ~0.181: white (4.5:1) beats the slate text (4.0:1) although a
    // plain luminance cutoff of 0.179 would have picked dark.
    expect(readableTextColor("#767676")).toBe(READABLE_TEXT_LIGHT)
    // Luminance ~0.216: the slate text (4.5:1) beats white (4.0:1).
    expect(readableTextColor("#808080")).toBe(READABLE_TEXT_DARK)
  })

  test("falls back to dark text for a non-hex value", () => {
    expect(readableTextColor("nope")).toBe(READABLE_TEXT_DARK)
  })
})

describe("tagGridCellStyle", () => {
  test("an applied tag is the full color with white text", () => {
    expect(tagGridCellStyle("#16A34A", true)).toEqual({
      backgroundColor: "#16A34A",
      color: "#ffffff",
      dotColor: "#ffffff",
      needsOutline: false,
    })
  })

  test("an unapplied tag is an opaque pastel (70% color, 30% white) with white text", () => {
    expect(tagGridCellStyle("#16A34A", false)).toEqual({
      backgroundColor: "#5cbf80",
      color: "#ffffff",
      dotColor: "#ffffff",
      needsOutline: false,
    })
  })

  test.each([
    null,
    undefined,
    "",
    "nope",
  ])("an uncolored or invalid color %j uses the neutral gray", (color) => {
    expect(tagGridCellStyle(color, true).backgroundColor).toBe(
      TAG_GRID_NEUTRAL_COLOR,
    )
    expect(tagGridCellStyle(color, false).backgroundColor).toBe("#afafaf")
  })

  test("a nearly white tag gets muted text and dot, and an opaque faded fill when not applied", () => {
    expect(tagGridCellStyle("#FFFFFF", true)).toEqual({
      backgroundColor: "#FFFFFF",
      color: "#667085",
      dotColor: "#667085",
      needsOutline: true,
    })
    expect(tagGridCellStyle("#FFFFFF", false)).toEqual({
      backgroundColor: "#EAECF0",
      color: "#667085",
      dotColor: "#667085",
      needsOutline: true,
    })
  })

  test.each([
    null,
    "nope",
  ])("needsOutline follows the normalized color: %j is the neutral gray, no outline", (color) => {
    expect(tagGridCellStyle(color, true).needsOutline).toBe(false)
  })

  test("every other fill has white text and a white dot", () => {
    expect(tagGridCellStyle("#FFC53D", false).dotColor).toBe("#ffffff")
    expect(tagGridCellStyle("#FFC53D", true).color).toBe("#ffffff")
    expect(tagGridCellStyle("#000000", true).color).toBe("#ffffff")
  })
})

describe("TAG_PRESET_COLORS", () => {
  test("holds nine distinct colors that already pass hexColorSchema unchanged", () => {
    expect(TAG_PRESET_COLORS).toHaveLength(9)
    expect(new Set(TAG_PRESET_COLORS).size).toBe(9)
    for (const color of TAG_PRESET_COLORS) {
      expect(hexColorSchema.parse(color)).toBe(color)
    }
  })
})

describe("solidTagBadgeStyle", () => {
  test("uses the composer's applied cell colour as its background", () => {
    const cell = tagGridCellStyle("#FF7A45", true)
    expect(solidTagBadgeStyle("#FF7A45")).toMatchObject({
      backgroundColor: cell.backgroundColor,
      borderColor: cell.backgroundColor,
    })
  })

  test.each([
    ...TAG_PRESET_COLORS,
    TAG_GRID_NEUTRAL_COLOR,
    "#000000",
  ])("has white text on %s, like the composer grid", (color) => {
    expect(solidTagBadgeStyle(color).color).toBe(READABLE_TEXT_LIGHT)
  })

  test("a nearly white tag gets the grid's muted text, so its name stays visible", () => {
    const style = solidTagBadgeStyle("#FFFFFF")
    expect(style.color).toBe(tagGridCellStyle("#FFFFFF", true).color)
    expect(style.color).not.toBe(style.backgroundColor)
  })

  test("gives a nearly white tag a faint border so it does not read as a hole", () => {
    const style = solidTagBadgeStyle("#FFFFFF")
    expect(style.borderColor).not.toBe(style.backgroundColor)
  })

  test("falls back to the neutral cell for a missing colour", () => {
    expect(solidTagBadgeStyle(null).backgroundColor).toBe(
      tagGridCellStyle(null, true).backgroundColor,
    )
  })
})
