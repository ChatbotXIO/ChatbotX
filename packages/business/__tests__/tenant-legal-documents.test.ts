import { createHash } from "node:crypto"
import { describe, expect, test } from "vitest"
import {
  buildLegalParty,
  type LegalDocument,
  type LegalDocumentSlug,
  type LegalSection,
  legalDocumentSlugs,
  legalDocuments,
  toMarkdown,
} from "../src/enterprise/tenant-legal-pages/documents"
import type { LegalPagesDetails } from "../src/enterprise/tenant-legal-pages/schema"

type Profile = {
  brandName: string | null
  details: Partial<LegalPagesDetails>
  preview?: boolean
}

const fullProfile: Profile = {
  brandName: "Banana Bot",
  details: {
    contactEmail: "legal@banana.example",
    countryCode: "VN",
    legalName: "Banana Agency Co., Ltd",
    registeredAddress: "12 Nguyen Hue\nDistrict 1\nHo Chi Minh City",
    registrationNumber: "0312345678",
  },
}

const profiles: Record<string, Profile> = {
  brandOnly: {
    brandName: "Banana Bot",
    details: { contactEmail: "legal@banana.example" },
  },
  emptyPreview: { brandName: null, details: {}, preview: true },
  full: fullProfile,
  legalNameOnly: {
    brandName: null,
    details: {
      contactEmail: "legal@banana.example",
      legalName: "Banana Agency Co., Ltd",
    },
  },
}

const partyOf = (
  profile: Profile,
  appUrl: string | null = "https://app.banana.example",
) =>
  buildLegalParty({
    appUrl,
    brandName: profile.brandName,
    details: {
      contactEmail: null,
      countryCode: null,
      legalName: null,
      registeredAddress: null,
      registrationNumber: null,
      ...profile.details,
    },
    preview: profile.preview ?? false,
  })

const FORBIDDEN = [
  "chatbotx",
  "ahachat",
  "1500 n grant",
  "denver",
  "colorado",
  "943-1678",
  "20241101845",
  "32-0770160",
  "[email protected]",
]

const TEMPLATE_LEFTOVER = /\bundefined\b|\bnull\b|\$\{|\{\{|\bNaN\b|\[object/
const OPTIONAL_DETAIL_LINE = /Registration number:/
const LIST_AFTER_BLANK_LINE = /\n\n\\?- item/
const UNESCAPED_ANGLE_BRACKET = /(?<!\\)</
const UNESCAPED_LINK_TEXT = /(?<!\\)\[x\]/

// The text was checked against its source once; this pins it. After a deliberate
// change, bump `revisedOn` in the registry and paste the new hash from the failure.
const PINNED_REVISIONS: Record<
  LegalDocumentSlug,
  { revisedOn: string; sha256: string }
> = {
  "cookie-policy": {
    revisedOn: "2026-12-30",
    sha256: "9298c42f58b784becb021891826db6effb21288f96645bbdcab2a5e5507149f1",
  },
  dpa: {
    revisedOn: "2026-12-30",
    sha256: "91ea4cbbba340dad83c5e8ff5b94cc2e704d36a73e197f30b77c18904726ba8e",
  },
  privacy: {
    revisedOn: "2026-12-30",
    sha256: "402bf9e599b3c2b2abcfbb342783e88c23a5017bdc4725e768480bfcceccc370",
  },
  terms: {
    revisedOn: "2026-12-30",
    sha256: "8eab3096011c5d2a40745cd6ae5fbe001b63ce86e279a6b7b8a1834bcc035311",
  },
}

const blockTexts = (
  block: LegalDocument["sections"][number]["blocks"][number],
) => (block.type === "paragraph" ? [block.text] : block.items)

const sectionTexts = (entry: LegalSection): string[] => [
  entry.heading,
  ...entry.blocks.flatMap(blockTexts),
  ...(entry.subsections ?? []).flatMap(sectionTexts),
]

const everyText = (document: LegalDocument): string[] => [
  document.title,
  ...(document.intro ?? []).flatMap(blockTexts),
  ...document.sections.flatMap(sectionTexts),
]

const fullText = (document: LegalDocument) => everyText(document).join("\n")

const build = (slug: LegalDocumentSlug, profile: string) =>
  legalDocuments[slug].build(partyOf(profiles[profile] as Profile))

describe.each(legalDocumentSlugs)("legal document %s", (slug) => {
  describe.each(Object.keys(profiles))("with the %s profile", (profile) => {
    test("never names the platform or its company", () => {
      const text = fullText(build(slug, profile)).toLowerCase()
      for (const forbidden of FORBIDDEN) {
        expect(text).not.toContain(forbidden)
      }
    })

    test("has no empty text, template leftovers or undefined values", () => {
      const document = build(slug, profile)
      for (const text of everyText(document)) {
        expect(text.trim()).not.toBe("")
      }
      expect(fullText(document)).not.toMatch(TEMPLATE_LEFTOVER)
    })
  })

  test("with an empty profile uses the preview placeholders", () => {
    expect(fullText(build(slug, "emptyPreview"))).toContain(
      "[Your legal entity]",
    )
  })

  test("the text is the pinned revision", () => {
    const sha256 = createHash("sha256")
      .update(toMarkdown(build(slug, "full")))
      .digest("hex")
    expect(
      { revisedOn: legalDocuments[slug].revisedOn, sha256 },
      `The text of ${slug} changed: bump revisedOn and update the hash`,
    ).toEqual(PINNED_REVISIONS[slug])
  })
})

describe("party and contact", () => {
  test("a blank legal name uses the brand name", () => {
    expect(fullText(build("dpa", "brandOnly"))).toContain("Banana Bot")
  })

  test("a blank brand name uses the legal name", () => {
    const text = fullText(build("terms", "legalNameOnly"))
    expect(text).toContain("Banana Agency Co., Ltd")
    expect(text).not.toContain(", operating ")
  })

  test("leaves out a blank address and registration number", () => {
    for (const slug of legalDocumentSlugs) {
      expect(fullText(build(slug, "brandOnly"))).not.toMatch(
        OPTIONAL_DETAIL_LINE,
      )
    }
  })

  test("a preview fills the values a live page cannot be without", () => {
    const party = partyOf(profiles.emptyPreview as Profile, null)
    expect(party.legal).toBe("[Your legal entity]")
    expect(party.email).toBe("[Your privacy contact email]")
    expect(party.appUrl).toBe("[Your domain]")
  })
})

describe("terms", () => {
  test.each([
    ["no country", "brandOnly"],
    ["only a legal name", "legalNameOnly"],
  ])("reads our country of establishment with %s", (_name, profile) => {
    expect(fullText(build("terms", profile))).toContain(
      "governed by the laws of our country of establishment",
    )
  })
})

describe("toMarkdown", () => {
  const document = (text: string): LegalDocument => ({
    sections: [
      {
        blocks: [
          { text, type: "paragraph" },
          { items: [text, "plain"], type: "list" },
        ],
        heading: text,
      },
    ],
    title: "Title",
  })

  test.each([
    ["<script>alert(1)</script>", "\\<script\\>alert(1)\\</script\\>"],
    ["<b>bold</b> & more", "\\<b\\>bold\\</b\\> \\& more"],
    ["[click](https://evil.example)", "\\[click\\](https://evil.example)"],
    [
      "![img](https://evil.example/x.png)",
      "!\\[img\\](https://evil.example/x.png)",
    ],
    ["`code`", "\\`code\\`"],
    [
      "*em* and **strong** and _u_",
      "\\*em\\* and \\*\\*strong\\*\\* and \\_u\\_",
    ],
    ["a | b", "a \\| b"],
    ["back\\slash", "back\\\\slash"],
    ["~~strike~~", "\\~\\~strike\\~\\~"],
  ])("escapes %s", (input, expected) => {
    const output = toMarkdown(document(input))
    expect(output).toContain(`\n\n${expected}\n\n- ${expected}\n- plain\n`)
    expect(output).toContain(`## ${expected}\n`)
  })

  test.each([
    ["# not a heading", "\\# not a heading"],
    ["- not a list", "\\- not a list"],
    ["+ not a list", "\\+ not a list"],
    ["1. not a list", "1\\. not a list"],
    ["2) not a list", "2\\) not a list"],
    ["> not a quote", "\\> not a quote"],
    ["=== not setext", "\\=== not setext"],
    ["    not code", "not code"],
  ])("escapes the start of a line: %s", (input, expected) => {
    const output = toMarkdown(document(input))
    expect(output).toContain(`\n\n${expected}\n\n`)
  })

  test("keeps a multi-line value in one paragraph and escapes every line", () => {
    const output = toMarkdown({
      sections: [
        {
          blocks: [
            {
              text: "12 Main St\n# Heading\n\n- item\n1. x",
              type: "paragraph",
            },
          ],
          heading: "H",
        },
      ],
      title: "T",
    })
    expect(output).toContain(
      "12 Main St\\\n\\# Heading\\\n\\- item\\\n1\\. x\n",
    )
    expect(output).not.toMatch(LIST_AFTER_BLANK_LINE)
  })

  test("escapes company values placed in a built document", () => {
    const output = toMarkdown(
      legalDocuments.terms.build(
        partyOf({
          ...fullProfile,
          details: {
            ...fullProfile.details,
            legalName: "<img src=x onerror=alert(1)> [x](javascript:alert(1))",
          },
        }),
      ),
    )
    expect(output).not.toMatch(UNESCAPED_ANGLE_BRACKET)
    expect(output).not.toMatch(UNESCAPED_LINK_TEXT)
  })
})
