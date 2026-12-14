"use client"

import { useDirection } from "@chatbotx.io/ui/components/ui/direction"
import { type CSSProperties, useEffect, useRef, useState } from "react"

/** Which sides of a sideways scroller have content that is scrolled out of view, in reading order (start is the left edge in left-to-right). */
export type ScrollEdges = { start: boolean; end: boolean }

const NO_EDGES: ScrollEdges = { start: false, end: false }

/** Below this many pixels a side counts as fully in view (sub-pixel rounding of scroll positions). */
const EDGE_TOLERANCE_PX = 1

/** The width of the fade that marks a side with hidden content; also the scroll padding, so a focused icon is never left under it. */
export const FADE_WIDTH = "1.25rem"

type ScrollMetrics = Pick<
  HTMLElement,
  "clientWidth" | "scrollLeft" | "scrollWidth"
>

/**
 * Which sides of a scroller hide content. `scrollLeft` is negative in a
 * right-to-left scroller; its distance from the start is what counts, so the
 * same rule serves both directions.
 */
export const scrollEdges = ({
  clientWidth,
  scrollLeft,
  scrollWidth,
}: ScrollMetrics): ScrollEdges => {
  const hidden = scrollWidth - clientWidth
  if (hidden <= EDGE_TOLERANCE_PX) {
    return NO_EDGES
  }
  const fromStart = Math.abs(scrollLeft)
  return {
    start: fromStart > EDGE_TOLERANCE_PX,
    end: fromStart < hidden - EDGE_TOLERANCE_PX,
  }
}

/**
 * The scroller's style: a mask that fades the sides with hidden content (none
 * while nothing is hidden), and a scroll padding of the same width, so an icon
 * scrolled into view for the keyboard clears the fade. A gradient cannot be
 * logical, so `isRtl` flips it.
 */
export const scrollerStyle = (
  { end, start }: ScrollEdges,
  isRtl: boolean,
): CSSProperties => {
  const style: CSSProperties = { scrollPaddingInline: FADE_WIDTH }
  if (!(start || end)) {
    return style
  }
  const left = isRtl ? end : start
  const right = isRtl ? start : end
  const mask = `linear-gradient(to right, ${left ? "transparent" : "black"}, black ${left ? FADE_WIDTH : "0"}, black calc(100% - ${right ? FADE_WIDTH : "0px"}), ${right ? "transparent" : "black"})`
  return { ...style, maskImage: mask, WebkitMaskImage: mask }
}

/**
 * Tracks which sides of a sideways scroller hide content: on scroll, when the
 * scroller or one of its children changes size (a wider pane) and when its
 * children change (an icon that appears or goes away adds to the scrollable
 * width without resizing anything). It only reads layout and sets two
 * booleans, so it never animates a layout property.
 */
export function useScrollEdges<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [edges, setEdges] = useState<ScrollEdges>(NO_EDGES)
  // The app's direction (its `DirectionProvider`): a language switch re-renders with the new side at once, with no scroll or resize to wait for.
  const isRtl = useDirection() === "rtl"

  useEffect(() => {
    const element = ref.current
    if (!element) {
      return
    }
    const update = () => {
      const next = scrollEdges(element)
      setEdges((current) =>
        current.start === next.start && current.end === next.end
          ? current
          : next,
      )
    }
    const resizeObserver = new ResizeObserver(update)
    const observeSizes = () => {
      resizeObserver.disconnect()
      resizeObserver.observe(element)
      for (const child of Array.from(element.children)) {
        resizeObserver.observe(child)
      }
    }
    const mutationObserver = new MutationObserver(() => {
      observeSizes()
      update()
    })
    observeSizes()
    update()
    mutationObserver.observe(element, { childList: true })
    element.addEventListener("scroll", update, { passive: true })
    return () => {
      element.removeEventListener("scroll", update)
      resizeObserver.disconnect()
      mutationObserver.disconnect()
    }
  }, [])

  return { ref, edges, isRtl }
}
