import type { ContentSet, ContentSetRow } from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import {
  applyRowTransition,
  type ContentSetTarget,
  cardsForAddedPages,
  listContentSetRowChoices,
  planRowTransition,
  rowPageCount,
  suppressedAfterManualChange,
  toContentSetCandidates,
  withManualFlags,
} from "@/features/broadcasts/lib/content-set-rows"
import type { ListMessengerMessageTemplatesResponse } from "@/features/integration-messenger/message-templates/schema/query"

type MessengerTemplate = ListMessengerMessageTemplatesResponse[number]

const set = (
  name: string,
  first: string,
  second: string,
  isDefault = false,
): ContentSet => ({
  name,
  isDefault,
  params: { "body.1": first, "body.2": second },
})

const template = (props: {
  id: string
  name: string
  inboxId: string
  sets: ContentSet[] | null
  status?: string
}): MessengerTemplate =>
  ({
    id: props.id,
    name: props.name,
    language: "vi",
    status: props.status ?? "APPROVED",
    parameterFormat: "POSITIONAL",
    components: [
      { type: "BODY", text: "Hi {{1}} {{2}}" },
      {
        type: "BUTTONS",
        buttons: [{ type: "POSTBACK", text: "Go", payload: "go-{{1}}" }],
      },
    ],
    contentSets: props.sets,
    integrationMessenger: { inboxId: props.inboxId },
  }) as unknown as MessengerTemplate

const defaults = set("Mặc định", "Xin chao", "Value two", true)
const tet = set("Tết", "Chúc mừng", "Năm mới")
const sale = set("Tết", "Giảm giá", "Tết này")

const templates = [
  template({
    id: "promo-a",
    name: "promo",
    inboxId: "A",
    sets: [defaults, tet],
  }),
  template({
    id: "promo-b",
    name: "promo",
    inboxId: "B",
    sets: [defaults, tet],
  }),
  template({ id: "promo-c", name: "promo", inboxId: "C", sets: [defaults] }),
  template({ id: "sale-a", name: "sale", inboxId: "A", sets: [sale] }),
  template({
    id: "promo-d",
    name: "promo",
    inboxId: "D",
    sets: [tet],
    status: "PENDING",
  }),
]
const templatesById = new Map(templates.map((item) => [item.id, item]))
const candidates = toContentSetCandidates(
  templates,
  new Set(["A", "B", "C", "D"]),
)

const promoTet: ContentSetRow = {
  templateName: "promo",
  language: "vi",
  setName: "Tết",
}
const promoDefault: ContentSetRow = { ...promoTet, setName: "Mặc định" }
const saleTet: ContentSetRow = { ...promoTet, templateName: "sale" }

const tetBody = { body: [{ text: "Chúc mừng" }, { text: "Năm mới" }] }
const saleBody = { body: [{ text: "Giảm giá" }, { text: "Tết này" }] }
const defaultBody = { body: [{ text: "Xin chao" }, { text: "Value two" }] }

const plan = (input: {
  rows: ContentSetRow[]
  prevRows?: ContentSetRow[]
  cards?: ContentSetTarget[]
  suppressed?: string[]
  newRow?: ContentSetRow
}) =>
  planRowTransition({
    rows: input.rows,
    prevRows: input.prevRows ?? [],
    cards: input.cards ?? [],
    candidates,
    templates: templatesById,
    suppressed: new Set(input.suppressed),
    newRow: input.newRow,
  })

/** A Page the controller wrote from a row: the button ids are generated. */
const written = (inboxId: string, templateId: string, templateData: unknown) =>
  expect.objectContaining({
    inboxId,
    templateId,
    templateData,
    rowOwned: true,
    manual: false,
    buttons: [expect.objectContaining({ label: "Go", flowId: "" })],
  })

const owned = (
  inboxId: string,
  templateId: string,
  templateData: unknown,
  extra: Partial<ContentSetTarget> = {},
): ContentSetTarget => ({
  inboxId,
  templateId,
  templateData: templateData as ContentSetTarget["templateData"],
  buttons: [{ id: "go", label: "Go", flowId: "" }],
  rowOwned: true,
  manual: false,
  ...extra,
})

describe("candidates and choices", () => {
  test("only approved templates of eligible Pages are candidates", () => {
    expect(candidates.map((candidate) => candidate.templateId)).toEqual([
      "promo-a",
      "promo-b",
      "promo-c",
      "sale-a",
    ])
    expect(
      toContentSetCandidates(templates, new Set(["A"])).map(
        (candidate) => candidate.templateId,
      ),
    ).toEqual(["promo-a", "sale-a"])
  })

  test("lists every template and set pair with the Pages that have it", () => {
    expect(
      listContentSetRowChoices(candidates).map((choice) => [
        choice.row.templateName,
        choice.row.setName,
        choice.pages,
      ]),
    ).toEqual([
      ["promo", "Mặc định", 3],
      ["promo", "Tết", 2],
      ["sale", "Tết", 1],
    ])
  })

  test("a row whose template or set is gone covers no Page", () => {
    expect(rowPageCount(promoTet, candidates)).toBe(2)
    expect(rowPageCount({ ...promoTet, setName: "Hè" }, candidates)).toBe(0)
  })
})

describe("planRowTransition", () => {
  test("choosing a row adds every Page whose template has the set, with its values", () => {
    const result = plan({ rows: [promoTet], newRow: promoTet })

    expect(result.add).toEqual([
      written("A", "promo-a", tetBody),
      written("B", "promo-b", tetBody),
    ])
    expect(result.replace).toEqual([])
    expect(result.remove).toEqual([])
    expect(result.confirmCount).toBe(0)
  })

  test("a set is overlaid on the template's default set", () => {
    const partial = template({
      id: "partial",
      name: "partial",
      inboxId: "E",
      sets: [
        defaults,
        { name: "Hè", isDefault: false, params: { "body.1": "Nắng" } },
      ],
    })
    const row = { templateName: "partial", language: "vi", setName: "Hè" }
    const result = planRowTransition({
      rows: [row],
      newRow: row,
      prevRows: [],
      cards: [],
      candidates: toContentSetCandidates([partial], new Set(["E"])),
      templates: new Map([["partial", partial]]),
      suppressed: new Set(),
    })

    expect(result.add[0]?.templateData).toEqual({
      body: [{ text: "Nắng" }, { text: "Value two" }],
    })
  })

  test("a later row overrides an earlier one on a shared Page, even with another template", () => {
    const result = plan({
      rows: [promoTet, saleTet],
      prevRows: [promoTet],
      newRow: saleTet,
      cards: [owned("A", "promo-a", tetBody), owned("B", "promo-b", tetBody)],
    })

    expect(result.add).toEqual([])
    expect(result.replace).toEqual([written("A", "sale-a", saleBody)])
  })

  test("removing the later row falls back to the earlier row on that Page", () => {
    const result = plan({
      rows: [promoTet],
      prevRows: [promoTet, saleTet],
      cards: [owned("A", "sale-a", saleBody), owned("B", "promo-b", tetBody)],
    })

    expect(
      result.replace.map((card) => [card.inboxId, card.templateId]),
    ).toEqual([["A", "promo-a"]])
    expect(result.replace[0]?.templateData).toEqual(tetBody)
    expect(result.remove).toEqual([])
  })

  test("removing a row removes only the Pages it added, never a manual Page", () => {
    const result = plan({
      rows: [],
      prevRows: [promoTet],
      cards: [
        owned("A", "promo-a", tetBody),
        { inboxId: "B", templateId: "promo-b", templateData: tetBody },
      ],
    })

    expect(result.remove).toEqual(["A"])
    expect(result.replace).toEqual([])
  })

  test("a Page the user kept keeps its exact payload when its coverage disappears", () => {
    const result = plan({
      rows: [],
      prevRows: [promoTet],
      cards: [{ inboxId: "B", templateId: "promo-b", templateData: tetBody }],
    })

    expect(result).toMatchObject({ add: [], remove: [], replace: [] })
  })

  test("a card whose deciding row did not change is left alone", () => {
    const handPicked = {
      inboxId: "A",
      templateId: "sale-a",
      templateData: saleBody,
      manual: true,
      rowOwned: true,
    }
    // The row deciding the Page is the same before and after: nothing is touched.
    const unchanged = plan({
      rows: [promoTet],
      prevRows: [promoTet],
      suppressed: ["B"],
      cards: [handPicked],
    })

    expect(unchanged).toMatchObject({ add: [], remove: [], replace: [] })
  })

  test("buttons are kept only when the template is unchanged", () => {
    const bound = [{ id: "go", label: "Go", flowId: "flow-1" }]
    const sameTemplate = plan({
      rows: [promoDefault],
      prevRows: [promoTet],
      newRow: promoDefault,
      cards: [owned("A", "promo-a", tetBody, { buttons: bound })],
    })
    const otherTemplate = plan({
      rows: [promoTet, saleTet],
      prevRows: [promoTet],
      newRow: saleTet,
      cards: [owned("A", "promo-a", tetBody, { buttons: bound })],
    })

    expect(sameTemplate.replace[0]?.buttons).toEqual(bound)
    expect(sameTemplate.replace[0]?.templateData).toEqual(defaultBody)
    expect(otherTemplate.replace[0]?.buttons).toEqual([
      expect.objectContaining({ label: "Go", flowId: "" }),
    ])
  })

  test("a replacement clears the card's own set choice and the manual flag", () => {
    const result = plan({
      rows: [promoDefault],
      prevRows: [promoTet],
      newRow: promoDefault,
      cards: [
        owned("A", "promo-a", tetBody, {
          contentSet: { kind: "named", name: "Tết" },
          manual: true,
        }),
      ],
    })

    expect(result.replace[0]).not.toHaveProperty("contentSet")
    expect(result.replace[0]?.manual).toBe(false)
    expect(result.replace[0]?.rowOwned).toBe(true)
  })

  test("reordering or removing rows never adds a Page, even one a refetch newly covers", () => {
    // The cards hold only A: B is covered by the rows but has no card and is not suppressed.
    const reordered = plan({
      rows: [saleTet, promoTet],
      prevRows: [promoTet, saleTet],
      cards: [owned("A", "sale-a", saleBody)],
    })
    const removed = plan({
      rows: [promoTet],
      prevRows: [promoTet, saleTet],
      cards: [owned("A", "sale-a", saleBody)],
    })

    expect(reordered.add).toEqual([])
    expect(removed.add).toEqual([])
    expect(removed.replace.map((card) => card.templateId)).toEqual(["promo-a"])
  })

  describe("Pages removed by hand", () => {
    test("a suppressed Page is not added back by a transition that is not a new choice", () => {
      const result = plan({
        rows: [promoTet, saleTet],
        prevRows: [promoTet],
        newRow: undefined,
        suppressed: ["B"],
        cards: [owned("A", "promo-a", tetBody)],
      })

      expect(result.add).toEqual([])
    })

    test("only a newly chosen row that covers it adds it back, and clears the suppression", () => {
      const result = plan({
        rows: [promoTet],
        newRow: promoTet,
        suppressed: ["B"],
      })

      expect(result.add.map((card) => card.inboxId)).toEqual(["A", "B"])
      expect(result.readdedFromSuppression).toEqual(["B"])

      const other = plan({
        rows: [saleTet],
        newRow: saleTet,
        suppressed: ["B"],
      })
      expect(other.add.map((card) => card.inboxId)).toEqual(["A"])
      expect(other.readdedFromSuppression).toEqual([])
    })

    test("reordering rows never brings a removed Page back", () => {
      const result = plan({
        rows: [saleTet, promoTet],
        prevRows: [promoTet, saleTet],
        suppressed: ["B"],
        cards: [owned("A", "sale-a", saleBody)],
      })

      expect(result.add).toEqual([])
      expect(result.replace.map((card) => card.templateId)).toEqual(["promo-a"])
    })
  })

  describe("asking before replacing hand-edited cards", () => {
    const handEdited = (inboxId: string, templateId: string) => ({
      ...owned(inboxId, templateId, tetBody),
      manual: true,
    })

    test("counts the manual cards a change replaces and removes", () => {
      const replaced = plan({
        rows: [promoTet, saleTet],
        prevRows: [promoTet],
        newRow: saleTet,
        cards: [handEdited("A", "promo-a"), owned("B", "promo-b", tetBody)],
      })
      const removed = plan({
        rows: [],
        prevRows: [promoTet],
        cards: [handEdited("A", "promo-a"), handEdited("B", "promo-b")],
      })

      expect(replaced.confirmCount).toBe(1)
      expect(removed.confirmCount).toBe(2)
    })

    test("a manual card with no template holds nothing to ask about", () => {
      const result = plan({
        rows: [promoTet],
        newRow: promoTet,
        cards: [{ inboxId: "A", manual: true }],
      })

      expect(result.replace).toHaveLength(1)
      expect(result.confirmCount).toBe(0)
    })

    test("the snapshot changes when an affected card or its replacement changes", () => {
      const input = {
        rows: [promoTet, saleTet],
        prevRows: [promoTet],
        newRow: saleTet,
      }
      const first = plan({ ...input, cards: [handEdited("A", "promo-a")] })
      const same = plan({ ...input, cards: [handEdited("A", "promo-a")] })
      const edited = plan({
        ...input,
        cards: [
          {
            ...handEdited("A", "promo-a"),
            templateData: { body: [{ text: "typed" }] },
          },
        ],
      })
      const moreCards = plan({
        ...input,
        cards: [handEdited("A", "promo-a"), handEdited("B", "promo-b")],
        rows: [saleTet],
        prevRows: [promoTet],
      })

      expect(same.snapshotKey).toBe(first.snapshotKey)
      expect(edited.snapshotKey).not.toBe(first.snapshotKey)
      expect(moreCards.snapshotKey).not.toBe(first.snapshotKey)
    })

    test("every card of a reopened draft counts as hand-edited", () => {
      const cards = withManualFlags(
        [
          { inboxId: "A", templateId: "promo-a", templateData: tetBody },
          { inboxId: "B", templateId: "promo-b", manual: false },
        ],
        new Set(["A", "B"]),
      )

      expect(cards.map((card) => card.manual)).toEqual([true, false])
    })
  })

  test("a row whose template vanished is ignored", () => {
    const gone: ContentSetRow = { ...promoTet, templateName: "deleted" }

    expect(plan({ rows: [gone], newRow: gone })).toMatchObject({
      add: [],
      replace: [],
      remove: [],
    })
  })
})

describe("applyRowTransition", () => {
  test("replaces in place, removes, and appends the added Pages", () => {
    const result = applyRowTransition(
      {
        inboxIds: ["A", "B", "Z"],
        targets: [
          owned("A", "promo-a", tetBody),
          owned("B", "promo-b", tetBody),
          { inboxId: "Z" },
        ],
      },
      {
        add: [owned("C", "promo-c", defaultBody)],
        remove: ["B"],
        replace: [owned("A", "sale-a", saleBody)],
        readdedFromSuppression: [],
        confirmCount: 0,
        snapshotKey: "[]",
      },
    )

    expect(result.inboxIds).toEqual(["A", "Z", "C"])
    expect(result.targets.map((target) => target.templateId)).toEqual([
      "sale-a",
      undefined,
      "promo-c",
    ])
  })
})

describe("cardsForAddedPages", () => {
  test("a Page a row covers gets that row's template and values, as the user's own", () => {
    const cards = cardsForAddedPages({
      inboxIds: ["A", "C"],
      rows: [promoTet, saleTet],
      candidates,
      templates: templatesById,
    })

    expect(cards).toEqual([
      expect.objectContaining({
        inboxId: "A",
        templateId: "sale-a",
        templateData: saleBody,
        manual: false,
      }),
    ])
    expect(cards[0]).not.toHaveProperty("rowOwned")
  })
})

describe("suppressedAfterManualChange", () => {
  const base = { rows: [promoTet], candidates, suppressed: new Set<string>() }

  test("a Page a row covers that the user removes is suppressed", () => {
    const next = suppressedAfterManualChange({
      ...base,
      prevInboxIds: ["A", "B", "Z"],
      inboxIds: ["A", "Z"],
    })

    expect([...next]).toEqual(["B"])
  })

  test("a Page no row covers is not suppressed, and adding a Page clears it", () => {
    expect(
      suppressedAfterManualChange({
        ...base,
        prevInboxIds: ["A", "Z"],
        inboxIds: ["A"],
      }).size,
    ).toBe(0)
    expect(
      suppressedAfterManualChange({
        ...base,
        suppressed: new Set(["B"]),
        prevInboxIds: ["A"],
        inboxIds: ["A", "B"],
      }).size,
    ).toBe(0)
  })
})
