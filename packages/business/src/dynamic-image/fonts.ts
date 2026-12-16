import type { DynamicImageFontFamily } from "@chatbotx.io/database/partials"
import { GlobalFonts } from "@napi-rs/canvas"
import {
  GREAT_VIBES_LATIN_400_NORMAL,
  GREAT_VIBES_VIETNAMESE_400_NORMAL,
  NOTO_SERIF_LATIN_400_ITALIC,
  NOTO_SERIF_LATIN_400_NORMAL,
  NOTO_SERIF_LATIN_700_NORMAL,
  NOTO_SERIF_VIETNAMESE_400_ITALIC,
  NOTO_SERIF_VIETNAMESE_400_NORMAL,
  NOTO_SERIF_VIETNAMESE_700_NORMAL,
  ROBOTO_LATIN_400_ITALIC,
  ROBOTO_LATIN_400_NORMAL,
  ROBOTO_LATIN_700_NORMAL,
  ROBOTO_VIETNAMESE_400_ITALIC,
  ROBOTO_VIETNAMESE_400_NORMAL,
  ROBOTO_VIETNAMESE_700_NORMAL,
} from "./font-data"

const SANS_ALIAS = "ChatbotXSans"
const SANS_VIETNAMESE_ALIAS = "ChatbotXSansVietnamese"
const SERIF_ALIAS = "ChatbotXSerif"
const SERIF_VIETNAMESE_ALIAS = "ChatbotXSerifVietnamese"
const SCRIPT_ALIAS = "ChatbotXScript"
const SCRIPT_VIETNAMESE_ALIAS = "ChatbotXScriptVietnamese"

/**
 * Skia has no fonts of its own — a bare server container ships none either,
 * so `ctx.fillText` silently draws nothing unless a font is registered here.
 *
 * Each family ships as a `latin` and a `vietnamese` subset (ChatbotX serves
 * Vietnamese contacts). The two subsets must have DIFFERENT aliases: Skia
 * resolves one face per alias and style and does not look for a missing glyph
 * among the other faces of that alias, so with a shared alias Ă ậ ặ ệ ộ ...
 * drew as empty boxes. Distinct aliases, listed together in the CSS family
 * string, make Skia fall back per glyph.
 *
 * The bytes come from `font-data.ts` (base64 string constants), not a
 * filesystem read: every path-based way to locate the vendored `.woff2`
 * files (`require.resolve`, an `import.meta.url`-relative `URL`,
 * `import.meta.dirname`) got mangled by the Next.js/Turbopack dev bundler in
 * a different way each time — a plain string constant has no module path or
 * `URL` for a bundler to statically analyze or rewrite.
 */
const FONT_FILES: ReadonlyArray<{ alias: string; base64: string }> = [
  { alias: SANS_ALIAS, base64: ROBOTO_LATIN_400_NORMAL },
  { alias: SANS_ALIAS, base64: ROBOTO_LATIN_700_NORMAL },
  { alias: SANS_ALIAS, base64: ROBOTO_LATIN_400_ITALIC },
  { alias: SANS_VIETNAMESE_ALIAS, base64: ROBOTO_VIETNAMESE_400_NORMAL },
  { alias: SANS_VIETNAMESE_ALIAS, base64: ROBOTO_VIETNAMESE_700_NORMAL },
  { alias: SANS_VIETNAMESE_ALIAS, base64: ROBOTO_VIETNAMESE_400_ITALIC },
  { alias: SERIF_ALIAS, base64: NOTO_SERIF_LATIN_400_NORMAL },
  { alias: SERIF_ALIAS, base64: NOTO_SERIF_LATIN_700_NORMAL },
  { alias: SERIF_ALIAS, base64: NOTO_SERIF_LATIN_400_ITALIC },
  { alias: SERIF_VIETNAMESE_ALIAS, base64: NOTO_SERIF_VIETNAMESE_400_NORMAL },
  { alias: SERIF_VIETNAMESE_ALIAS, base64: NOTO_SERIF_VIETNAMESE_700_NORMAL },
  { alias: SERIF_VIETNAMESE_ALIAS, base64: NOTO_SERIF_VIETNAMESE_400_ITALIC },
  { alias: SCRIPT_ALIAS, base64: GREAT_VIBES_LATIN_400_NORMAL },
  { alias: SCRIPT_VIETNAMESE_ALIAS, base64: GREAT_VIBES_VIETNAMESE_400_NORMAL },
]

const SANS_FAMILIES = `${SANS_ALIAS}, ${SANS_VIETNAMESE_ALIAS}`

const FONT_FAMILY_ALIASES: Record<DynamicImageFontFamily, string> = {
  arial: SANS_FAMILIES,
  serif: `${SERIF_ALIAS}, ${SERIF_VIETNAMESE_ALIAS}`,
  roboto: SANS_FAMILIES,
  greatVibes: `${SCRIPT_ALIAS}, ${SCRIPT_VIETNAMESE_ALIAS}`,
}

let registered = false

export function ensureDynamicImageFontsRegistered(): void {
  if (registered) {
    return
  }
  for (const font of FONT_FILES) {
    GlobalFonts.register(Buffer.from(font.base64, "base64"), font.alias)
  }
  registered = true
}

export function resolveDynamicImageFontFamily(
  family: DynamicImageFontFamily,
): string {
  return FONT_FAMILY_ALIASES[family]
}
