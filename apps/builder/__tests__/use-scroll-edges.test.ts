import { describe, expect, test } from "vitest"
import {
  FADE_WIDTH,
  scrollEdges,
  scrollerStyle,
} from "../src/features/conversations/components/filters/use-scroll-edges"

describe("scrollEdges", () => {
  test.each([
    [
      "content that fits",
      { clientWidth: 300, scrollLeft: 0, scrollWidth: 300 },
      { start: false, end: false },
    ],
    [
      "a sub-pixel overflow",
      { clientWidth: 300, scrollLeft: 0, scrollWidth: 300.5 },
      { start: false, end: false },
    ],
    [
      "the start of an overflowing row",
      { clientWidth: 300, scrollLeft: 0, scrollWidth: 400 },
      { start: false, end: true },
    ],
    [
      "the middle",
      { clientWidth: 300, scrollLeft: 40, scrollWidth: 400 },
      { start: true, end: true },
    ],
    [
      "the end",
      { clientWidth: 300, scrollLeft: 100, scrollWidth: 400 },
      { start: true, end: false },
    ],
    [
      "the start of a right-to-left row",
      { clientWidth: 300, scrollLeft: 0, scrollWidth: 400 },
      { start: false, end: true },
    ],
    [
      "the end of a right-to-left row (negative scrollLeft)",
      { clientWidth: 300, scrollLeft: -100, scrollWidth: 400 },
      { start: true, end: false },
    ],
  ])("%s", (_name, metrics, expected) => {
    expect(scrollEdges(metrics)).toEqual(expected)
  })
})

describe("scrollerStyle", () => {
  test("no mask while nothing is hidden, but the scroll padding stays", () => {
    expect(scrollerStyle({ start: false, end: false }, false)).toEqual({
      scrollPaddingInline: FADE_WIDTH,
    })
  })

  test("the scroll padding is the fade's width, so a focused icon clears the fade", () => {
    const style = scrollerStyle({ start: true, end: true }, false)
    expect(style.scrollPaddingInline).toBe(FADE_WIDTH)
    expect(String(style.maskImage).includes(FADE_WIDTH)).toBe(true)
  })

  test("fades the left edge for a hidden start in left-to-right, and the right edge in right-to-left", () => {
    const ltr = scrollerStyle({ start: true, end: false }, false)?.maskImage
    const rtl = scrollerStyle({ start: true, end: false }, true)?.maskImage
    expect(ltr?.startsWith("linear-gradient(to right, transparent,")).toBe(true)
    expect(ltr?.endsWith(", black)")).toBe(true)
    expect(rtl?.startsWith("linear-gradient(to right, black,")).toBe(true)
    expect(rtl?.endsWith(", transparent)")).toBe(true)
  })

  test("fades both edges when both hide icons", () => {
    const mask = scrollerStyle({ start: true, end: true }, false)?.maskImage
    expect(mask?.startsWith("linear-gradient(to right, transparent,")).toBe(
      true,
    )
    expect(mask?.endsWith(", transparent)")).toBe(true)
  })
})
