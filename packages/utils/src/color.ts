import { z } from "zod"

/** `#RRGGBB` (no alpha), either case. */
export const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

export const hexColorSchema = z
  .string()
  .regex(HEX_COLOR_PATTERN, "Color must be a hex color like #1A2B3C")
  // One stored spelling, so equal colors compare equal.
  .transform((value) => value.toUpperCase())
  .describe("Hex color `#RRGGBB` (no alpha), for example `#1A2B3C`.")

export const READABLE_TEXT_DARK = "#0f172a"
export const READABLE_TEXT_LIGHT = "#ffffff"

/** Linear-light channel value from an sRGB byte (WCAG 2.x). */
const linearChannel = (byte: number): number => {
  const unit = byte / 255
  return unit <= 0.039_28 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4
}

const channelByte = (hex: string, start: number): number =>
  Number.parseInt(hex.slice(start, start + 2), 16)

/** Relative luminance (WCAG 2.x) of `#RRGGBB`. */
const relativeLuminance = (hex: string): number =>
  0.2126 * linearChannel(channelByte(hex, 1)) +
  0.7152 * linearChannel(channelByte(hex, 3)) +
  0.0722 * linearChannel(channelByte(hex, 5))

/** Relative luminance above which a color is nearly white. */
const VERY_LIGHT_LUMINANCE = 0.85

/** Whether `#RRGGBB` is so light it needs an outline to read as a shape on a light surface. */
export const isVeryLightColor = (hex: string): boolean =>
  HEX_COLOR_PATTERN.test(hex) && relativeLuminance(hex) > VERY_LIGHT_LUMINANCE

/** WCAG contrast ratio between two `#RRGGBB` colors. */
export const contrastRatio = (first: string, second: string): number => {
  const a = relativeLuminance(first)
  const b = relativeLuminance(second)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

/**
 * Dark or light text, whichever has the higher WCAG contrast ratio against
 * `hex`, measured against the actual text colors (not a luminance cutoff).
 * Anything that is not `#RRGGBB` falls back to dark text.
 */
export const readableTextColor = (hex: string): string => {
  if (!HEX_COLOR_PATTERN.test(hex)) {
    return READABLE_TEXT_DARK
  }
  return contrastRatio(hex, READABLE_TEXT_LIGHT) >
    contrastRatio(hex, READABLE_TEXT_DARK)
    ? READABLE_TEXT_LIGHT
    : READABLE_TEXT_DARK
}

/** Fill of a grid cell whose tag has no color. */
export const TAG_GRID_NEUTRAL_COLOR = "#8C8C8C"

/** Share of the tag color kept in the fill of a cell the contact does not have. */
export const TAG_GRID_UNAPPLIED_ALPHA = 0.4

/** `#RRGGBB` as `rgba(r, g, b, alpha)`. */
const hexToRgbaString = (hex: string, alpha: number): string =>
  `rgba(${channelByte(hex, 1)}, ${channelByte(hex, 3)}, ${channelByte(hex, 5)}, ${alpha})`

/** Muted text, and the dot, on a nearly white cell, where white would vanish. */
export const TAG_GRID_LIGHT_FILL_TEXT_COLOR = "#667085"
/** Opaque faded fill of a nearly white tag the contact does not have (40% white disappears into the surface). */
export const TAG_GRID_LIGHT_FILL_UNAPPLIED_COLOR = "#EAECF0"

export type TagGridCellStyle = {
  backgroundColor: string
  color: string
  /** Color of the applied-tag corner dot. */
  dotColor: string
  /** The tag color is nearly white: the cell needs an outline to not read as a hole. */
  needsOutline: boolean
}

/**
 * Inline style of a composer tag-grid cell: the tag color (neutral gray when
 * it has none) at full strength when the contact has the tag and at 40% alpha
 * when not, with white text and dot. A nearly white tag, where white would
 * vanish, gets muted gray text and dot, and an opaque faded fill when not
 * applied, and asks for an outline.
 */
export const tagGridCellStyle = (
  color: string | null | undefined,
  isApplied: boolean,
): TagGridCellStyle => {
  const base =
    color && HEX_COLOR_PATTERN.test(color) ? color : TAG_GRID_NEUTRAL_COLOR
  if (isVeryLightColor(base)) {
    return {
      backgroundColor: isApplied ? base : TAG_GRID_LIGHT_FILL_UNAPPLIED_COLOR,
      color: TAG_GRID_LIGHT_FILL_TEXT_COLOR,
      dotColor: TAG_GRID_LIGHT_FILL_TEXT_COLOR,
      needsOutline: true,
    }
  }
  return {
    backgroundColor: isApplied
      ? base
      : hexToRgbaString(base, TAG_GRID_UNAPPLIED_ALPHA),
    color: READABLE_TEXT_LIGHT,
    dotColor: READABLE_TEXT_LIGHT,
    needsOutline: false,
  }
}

/** WCAG AA contrast for small text. */
const WCAG_AA_TEXT_CONTRAST = 4.5

/** Last resort text colour of a badge on which neither the dark nor the light text reaches AA. */
const BADGE_TEXT_BLACK = "#000000"

/**
 * Text of a badge on `background`: the better of the dark and light text
 * (`readableTextColor`), and pure black when even that stays under AA (a mid
 * grey such as `#7A7A7A` gives white 4.29:1 and slate less than that, black 5.0:1).
 */
const badgeTextColor = (background: string): string => {
  const text = readableTextColor(background)
  return contrastRatio(background, text) >= WCAG_AA_TEXT_CONTRAST
    ? text
    : BADGE_TEXT_BLACK
}

/**
 * A tag shown as a solid badge in the composer's colours (the applied cell of
 * `tagGridCellStyle`): the full tag colour and a faint border only for a nearly
 * white tag. Its text is dark or light by WCAG contrast and always reaches AA
 * (4.5:1), because a badge's small text must meet it on mid-light colours where
 * the grid's always-light text does not. One rule for every place that names a
 * tag in the inbox.
 */
export const solidTagBadgeStyle = (
  color: string | null | undefined,
): { backgroundColor: string; borderColor: string; color: string } => {
  const cell = tagGridCellStyle(color, true)
  return {
    backgroundColor: cell.backgroundColor,
    borderColor: cell.needsOutline
      ? "rgba(0, 0, 0, 0.1)"
      : cell.backgroundColor,
    color: badgeTextColor(cell.backgroundColor),
  }
}

/** Colors offered as one-click swatches when a tag gets a color (all `#RRGGBB`, upper case). */
export const TAG_PRESET_COLORS = [
  "#0E2F44",
  "#FF7A45",
  "#FA8C16",
  "#13C2C2",
  "#1890FF",
  "#597EF7",
  "#9254DE",
  "#FFC53D",
  "#1CAE67",
] as const
