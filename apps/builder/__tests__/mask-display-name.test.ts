// @vitest-environment node

import { describe, expect, test } from "vitest"
import { maskDisplayName } from "../src/features/connect-links/lib/mask-display-name"

describe("maskDisplayName", () => {
  test("keeps the first two and the last character of a longer name", () => {
    expect(maskDisplayName("Klee Studio")).toBe("Kl•••o")
  })

  test("a short name keeps only its first character", () => {
    expect(maskDisplayName("Al")).toBe("A•••")
    expect(maskDisplayName("Ann")).toBe("A•••")
  })

  test("a name with nothing to show is fully masked", () => {
    expect(maskDisplayName("   ")).toBe("•••")
  })

  test("never splits a surrogate pair or a ZWJ emoji sequence", () => {
    const family = "👨‍👩‍👧"
    expect(maskDisplayName(`${family}${family}x${family}`)).toBe(
      `${family}${family}•••${family}`,
    )
    expect(maskDisplayName("😀😀😀😀")).toBe("😀😀•••😀")
  })

  test("cuts CJK names and combining marks on grapheme boundaries", () => {
    expect(maskDisplayName("王小明咖啡館")).toBe("王小•••館")
    // "é" written as e + U+0301 stays one unit.
    expect(maskDisplayName("e\u0301cole")).toBe("e\u0301c•••e")
  })
})
