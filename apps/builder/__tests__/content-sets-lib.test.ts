import type { MessengerTemplateComponent } from "@chatbotx.io/flow-config"
import { describe, expect, test } from "vitest"
import {
  type CardSetChoice,
  type ContentSetCopy,
  compatibleCopies,
  describeBroadcastContentSet,
  effectOn,
  expectedSetOf,
  isDefaultLocked,
  isNameTaken,
  movesDefaultOn,
  seedContentSetParams,
  shownSetOf,
  templateExcerpt,
} from "@/features/integration-messenger/message-templates/lib/content-sets"

const copy = (
  templateId: string,
  sets: { name: string; params: Record<string, string>; isDefault?: boolean }[],
  overrides: Partial<ContentSetCopy> = {},
): ContentSetCopy => ({
  templateId,
  integrationMessengerId: `im-${templateId}`,
  pageName: `Page ${templateId}`,
  status: "APPROVED",
  contentSets: sets.map((set) => ({ isDefault: false, ...set })),
  compatible: true,
  ...overrides,
})

describe("excerpt", () => {
  test("the excerpt is the body text", () => {
    expect(
      templateExcerpt([
        { type: "HEADER", text: "x" },
        { type: "BODY", text: "Body" },
      ]),
    ).toBe("Body")
  })
})

describe("what saving a set does to a Page", () => {
  const start = { "body.1": "Old" }
  const next = { "body.1": "Ann" }
  const effect = (sets: Parameters<typeof copy>[1], name = "Tết") =>
    effectOn({ copy: copy("a", sets), name, start, next })

  test("fill, update, unchanged and replaceSeparateEdits, matching the set by name", () => {
    expect(effect([])).toBe("fill")
    expect(effect([{ name: "Other", params: { "body.1": "Zed" } }])).toBe(
      "fill",
    )
    expect(effect([{ name: "tết", params: start }])).toBe("update")
    expect(effect([{ name: "TẾT", params: next }], "tết")).toBe("unchanged")
    expect(effect([{ name: "tết", params: { "body.1": "Bo" } }])).toBe(
      "replaceSeparateEdits",
    )
  })

  test("the compatible copies come anchor first", () => {
    const copies = [
      copy("a", []),
      copy("x", [], { compatible: false }),
      copy("anchor", []),
    ]

    expect(compatibleCopies(copies, "anchor").map((c) => c.templateId)).toEqual(
      ["anchor", "a"],
    )
  })

  test("a name is taken by another set of the template, ignoring case and Unicode form", () => {
    const sets = [
      { name: "T\u1ebft", isDefault: true, params: {} },
      { name: "Khác", isDefault: false, params: {} },
    ]

    expect(isNameTaken(sets, "te\u0302\u0301t".replace("te", "Te"), null)).toBe(
      true,
    )
    expect(isNameTaken(sets, "khác", null)).toBe(true)
    expect(isNameTaken(sets, "Mới", null)).toBe(false)
    // Renaming a set to its own name is not a clash.
    expect(isNameTaken(sets, "tết", "Tết")).toBe(false)
  })
})

describe("broadcast seeding and labels", () => {
  const components: MessengerTemplateComponent[] = [
    { type: "BODY", text: "Hi {{1}}, order {{2}}" },
  ]
  const template = {
    components,
    parameterFormat: "POSITIONAL",
    contentSets: [
      {
        name: "Mặc định",
        isDefault: true,
        params: { "body.1": "Ann", "body.2": "#1" },
      },
      {
        name: "Tết",
        isDefault: false,
        params: { "body.1": "Chúc", "body.2": "Tết" },
      },
    ],
  }

  test("seeds the named set, else the default set, else blanks", () => {
    expect(seedContentSetParams(template, "tết").body).toEqual([
      { text: "Chúc" },
      { text: "Tết" },
    ])
    expect(seedContentSetParams(template, "Unknown").body).toEqual([
      { text: "Ann" },
      { text: "#1" },
    ])
    expect(
      seedContentSetParams({ ...template, contentSets: null }, "Tết").body,
    ).toEqual([{ text: "" }, { text: "" }])
  })

  test("autoFilled while the values equal a set, edited when they match none", () => {
    const base = { template, setName: "Tết" }

    expect(
      describeBroadcastContentSet({
        ...base,
        templateData: { body: [{ text: "Chúc" }, { text: "Tết" }] },
      }),
    ).toEqual({
      origin: "autoFilled",
      matchedSet: "Tết",
      usedDefaultInstead: false,
      remaining: 0,
    })
    expect(
      describeBroadcastContentSet({
        ...base,
        templateData: { body: [{ text: "Chúc" }, { text: "x" }] },
      }),
    ).toMatchObject({ origin: "edited", matchedSet: undefined })
  })

  test("a reopened draft whose values equal ANOTHER set is autoFilled with that set", () => {
    const state = describeBroadcastContentSet({
      template,
      setName: undefined,
      templateData: { body: [{ text: "Chúc" }, { text: "Tết" }] },
    })

    expect(state).toMatchObject({ origin: "autoFilled", matchedSet: "Tết" })
  })

  test("flags a chosen set the template lacks only when its default stood in", () => {
    const data = { body: [{ text: "Ann" }, { text: "#1" }] }

    expect(
      describeBroadcastContentSet({
        template,
        setName: "Trung thu",
        templateData: data,
      }).usedDefaultInstead,
    ).toBe(true)
    expect(
      describeBroadcastContentSet({
        template: { ...template, contentSets: null },
        setName: "Trung thu",
        templateData: data,
      }).usedDefaultInstead,
    ).toBe(false)
  })

  describe("hand edits the matched set does not cover", () => {
    const partial: Parameters<typeof seedContentSetParams>[0] = {
      components,
      parameterFormat: "POSITIONAL",
      contentSets: [
        {
          name: "Mặc định",
          isDefault: true,
          params: { "body.1": "Ann", "body.2": "#1" },
        },
        { name: "Tết", isDefault: false, params: { "body.1": "Chúc" } },
      ],
    }

    test("the set merged over the default set is what the card must hold", () => {
      expect(
        describeBroadcastContentSet({
          template: partial,
          setName: "Tết",
          templateData: { body: [{ text: "Chúc" }, { text: "#1" }] },
        }),
      ).toMatchObject({ origin: "autoFilled", matchedSet: "Tết" })
    })

    test("a field the set does not fill but the user typed is an edit", () => {
      const noDefault = {
        ...partial,
        contentSets: [
          { name: "Tết", isDefault: false, params: { "body.1": "Chúc" } },
        ],
      }

      expect(
        describeBroadcastContentSet({
          template: noDefault,
          setName: "Tết",
          templateData: { body: [{ text: "Chúc" }, { text: "typed" }] },
        }),
      ).toMatchObject({ origin: "edited", matchedSet: undefined })
    })

    test("a key filled only by the default set that the user changed is an edit", () => {
      expect(
        describeBroadcastContentSet({
          template: partial,
          setName: "Tết",
          templateData: { body: [{ text: "Chúc" }, { text: "changed" }] },
        }),
      ).toMatchObject({ origin: "edited", matchedSet: undefined })
    })
  })

  test("counts the required fields still blank", () => {
    expect(
      describeBroadcastContentSet({
        template: { ...template, contentSets: null },
        setName: undefined,
        templateData: { body: [{ text: "Ann" }, { text: "" }] },
      }),
    ).toEqual({
      origin: null,
      matchedSet: undefined,
      usedDefaultInstead: false,
      remaining: 1,
    })
  })
})

describe("default flag", () => {
  test("a set made the default moves the default of a Page whose default is another set", () => {
    const onOther = copy("b", [
      { name: "Other", params: {}, isDefault: true },
      { name: "A", params: {} },
    ])
    const onSame = copy("c", [{ name: "A", params: {}, isDefault: true }])
    const none = copy("d", [])

    expect(
      movesDefaultOn({ copy: onOther, name: "a", makesDefault: true }),
    ).toBe(true)
    expect(
      movesDefaultOn({ copy: onSame, name: "a", makesDefault: true }),
    ).toBe(false)
    expect(movesDefaultOn({ copy: none, name: "a", makesDefault: true })).toBe(
      false,
    )
    expect(
      movesDefaultOn({ copy: onOther, name: "A", makesDefault: false }),
    ).toBe(false)
  })

  test("a default of a Page with other sets is locked, the only set of a Page is not", () => {
    const withOthers = copy("a", [
      { name: "A", params: {}, isDefault: true },
      { name: "B", params: {} },
    ])
    const alone = copy("b", [{ name: "A", params: {}, isDefault: true }])

    expect(isDefaultLocked([alone, withOthers], "a")).toBe(true)
    expect(isDefaultLocked([alone], "A")).toBe(false)
  })
})

describe("the set a card is filled from", () => {
  test("a named card choice wins over the row's set", () => {
    expect(
      expectedSetOf({ card: { kind: "named", name: "Tết" }, row: "Mặc định" }),
    ).toBe("Tết")
  })

  test("choosing the template's default set ignores the row's set", () => {
    expect(
      expectedSetOf({ card: { kind: "templateDefault" }, row: "Tết" }),
    ).toBeUndefined()
  })

  test("no card choice follows the row's set", () => {
    expect(expectedSetOf({ card: undefined, row: "Tết" })).toBe("Tết")
  })

  test("a card shows its own choice, else the set it matches, else the set it is expected to hold", () => {
    const sets = [
      { name: "Mặc định", params: {}, isDefault: true },
      { name: "Tết", params: {}, isDefault: false },
    ]
    const shown = (props: {
      card?: CardSetChoice
      matched?: string
      expected?: string
    }) =>
      shownSetOf({
        card: props.card,
        matched: props.matched,
        expected: props.expected,
        sets,
      })

    expect(shown({ card: { kind: "named", name: "Tết" } })).toBe("Tết")
    expect(shown({ card: { kind: "templateDefault" } })).toBeUndefined()
    expect(shown({ matched: "Mặc định", expected: "Tết" })).toBe("Mặc định")
    expect(shown({ expected: "tết" })).toBe("Tết")
    expect(shown({ expected: "Unknown" })).toBeUndefined()
  })
})
