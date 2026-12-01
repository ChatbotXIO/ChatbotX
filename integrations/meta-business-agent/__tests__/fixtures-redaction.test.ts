import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"

const FIXTURES_DIR = join(import.meta.dirname, "fixtures")
const fixtureNames = readdirSync(FIXTURES_DIR).filter((name) =>
  name.endsWith(".json"),
)

const FORBIDDEN: readonly { label: string; pattern: RegExp }[] = [
  { label: "Meta opaque id (pfbid)", pattern: /pfbid/i },
  { label: "access token (EAA...)", pattern: /\bEAA[A-Za-z0-9]{10,}/ },
  { label: "bearer credential", pattern: /Bearer [A-Za-z0-9_-]{12,}/ },
  { label: "trace id key", pattern: /fbtrace_id/i },
  { label: "long numeric id or phone number", pattern: /\d{9,}/ },
  { label: "phone number with +", pattern: /\+\d[\d\s-]{6,}/ },
  { label: "IPv4 address", pattern: /\b\d{1,3}(?:\.\d{1,3}){3}\b/ },
  { label: "24-hex run id", pattern: /\b[0-9a-f]{24}\b/ },
]

describe("fixtures redaction", () => {
  test("there are fixtures to check", () => {
    expect(fixtureNames.length).toBeGreaterThan(0)
  })

  test.each(
    fixtureNames,
  )("%s holds no token, phone, entity or trace literal", (name) => {
    const text = readFileSync(join(FIXTURES_DIR, name), "utf8")
    for (const { label, pattern } of FORBIDDEN) {
      expect(pattern.test(text), `${name}: ${label}`).toBe(false)
    }
  })
})
