// @vitest-environment node
import { describe, expect, test } from "vitest"
import {
  canonicalConditionRows,
  collectTriggerConditionReferences,
  countRowsWithUnshippedReferences,
  remapTriggerConditions,
  type TriggerConditionRow,
} from "../src/template/trigger-conditions"

const row = (
  type: string,
  sourceId: string | null,
  value: unknown = null,
): TriggerConditionRow => ({ type, sourceId, operator: null, value })

describe("collectTriggerConditionReferences", () => {
  test("reads the resource a row names by its event type", () => {
    const byKind = collectTriggerConditionReferences([
      row("tagApplied", "11"),
      row("customFieldValueChanged", "12"),
      row("dateTimeBasedTrigger", "13"),
      row("subscribedToSequence", "14"),
      row("productOrdered", "15"),
      row("categoryAddedToCart", "16"),
      row("pipelineItemCreated", "17"),
    ])
    expect(
      Object.fromEntries([...byKind].map(([k, v]) => [k, [...v]])),
    ).toEqual({
      tag: ["11"],
      customField: ["12", "13"],
      sequence: ["14"],
      product: ["15"],
      productCategory: ["16"],
      pipeline: ["17"],
    })
  })

  test("a moved-to-stage row also names its destination stage", () => {
    const byKind = collectTriggerConditionReferences([
      row("pipelineItemMovedToStage", "17", { stageId: "18" }),
    ])
    expect([...(byKind.get("pipelineStage") ?? [])]).toEqual(["18"])
  })

  test("ignores unpinned rows, non-numeric ids and types without a resource", () => {
    const byKind = collectTriggerConditionReferences([
      row("pipelineItemCreated", null),
      row("productOrdered", ""),
      row("contactInfoUpdated", "phone"),
      row("newOrder", "123"),
      row("channelOrderCreated", "123"),
      row("tagApplied", "not-an-id"),
    ])
    expect(byKind.size).toBe(0)
  })
})

describe("remapTriggerConditions", () => {
  const idMaps = {
    tag: new Map([["11", "211"]]),
    pipeline: new Map([["17", "217"]]),
    pipelineStage: new Map([["18", "218"]]),
  }

  test("points rows at this workspace's copies, stage included", () => {
    const { conditions, dropped } = remapTriggerConditions(
      [
        row("tagApplied", "11"),
        row("pipelineItemMovedToStage", "17", { stageId: "18", keep: true }),
        row("newOrder", null),
        row("channelOrderCreated", null),
      ],
      idMaps,
    )
    expect(dropped).toEqual([])
    expect(conditions).toEqual([
      row("tagApplied", "211"),
      row("pipelineItemMovedToStage", "217", { stageId: "218", keep: true }),
      row("newOrder", null),
      row("channelOrderCreated", null),
    ])
  })

  test("drops a row whose reference did not make it across, never widening it", () => {
    const { conditions, dropped } = remapTriggerConditions(
      [row("tagApplied", "11"), row("productOrdered", "99")],
      idMaps,
    )
    expect(conditions).toEqual([row("tagApplied", "211")])
    expect(dropped).toEqual([{ index: 1, kind: "product", id: "99" }])
  })

  test("a value that cannot be a real id in a resource slot is dropped, not kept", () => {
    const { conditions, dropped } = remapTriggerConditions(
      [row("tagApplied", "not-an-id")],
      idMaps,
    )
    expect(conditions).toEqual([])
    expect(dropped).toEqual([{ index: 0, kind: "tag", id: "not-an-id" }])
  })

  test("drops a moved-to-stage row whose stage is unknown even when its pipeline maps", () => {
    const { conditions, dropped } = remapTriggerConditions(
      [row("pipelineItemMovedToStage", "17", { stageId: "77" })],
      idMaps,
    )
    expect(conditions).toEqual([])
    expect(dropped).toEqual([{ index: 0, kind: "pipelineStage", id: "77" }])
  })

  test("bot (un)block rows name no resource and are copied as they are", () => {
    const rows = [
      row("contactBlockedBot", null),
      row("contactUnblockedBot", null),
    ]
    expect(collectTriggerConditionReferences(rows).size).toBe(0)
    expect(remapTriggerConditions(rows, idMaps)).toEqual({
      conditions: rows,
      dropped: [],
    })
  })
})

describe("canonicalConditionRows", () => {
  test("is independent of row order and fills missing columns with null", () => {
    const a = canonicalConditionRows([
      { type: "b", sourceId: null, operator: null, value: undefined },
      row("a", "1"),
    ])
    const b = canonicalConditionRows([row("a", "1"), row("b", null)])
    expect(a).toEqual(b)
  })
})

describe("countRowsWithUnshippedReferences", () => {
  const empty = () => new Set<string>()
  const shipped = {
    sequence: empty(),
    product: empty(),
    productCategory: empty(),
    pipeline: new Set(["17"]),
    pipelineStage: empty(),
  }

  test("counts rows naming something the template does not carry", () => {
    expect(
      countRowsWithUnshippedReferences(
        [
          row("tagApplied", "12"),
          row("productOrdered", "15"),
          row("pipelineItemMovedToStage", "17", { stageId: "18" }),
          row("newOrder", null),
        ],
        shipped,
      ),
    ).toBe(2)
  })

  test("a kind left out of `shipped` is not checked", () => {
    expect(
      countRowsWithUnshippedReferences([row("tagApplied", "12")], {}),
    ).toBe(0)
  })
})

describe("post-comment trigger conditions", () => {
  const pinnedInbox = row("contactCommentedOnPost", "21", {
    scope: "any",
    channelPostIds: [],
  })
  const pinnedPosts = row("contactFirstCommentedOnPost", null, {
    scope: "selected",
    channelPostIds: ["31", "32"],
  })
  const unpinned = row("contactCommentedOnPost", null, {
    scope: "publishedFromPosts",
    channelPostIds: [],
  })

  test("names the page and the posts it pins", () => {
    const byKind = collectTriggerConditionReferences([pinnedInbox, pinnedPosts])
    expect(
      Object.fromEntries([...byKind].map(([k, v]) => [k, [...v]])),
    ).toEqual({ inbox: ["21"], channelPost: ["31", "32"] })
  })

  test("a row that pins nothing names nothing", () => {
    expect(collectTriggerConditionReferences([unpinned]).size).toBe(0)
  })

  test("drops a row that pins a page or posts, since neither travels", () => {
    const { conditions, dropped } = remapTriggerConditions(
      [pinnedInbox, pinnedPosts, unpinned],
      {},
    )
    expect(conditions).toEqual([unpinned])
    expect(dropped).toEqual([
      { index: 0, kind: "inbox", id: "21" },
      { index: 1, kind: "channelPost", id: "31" },
    ])
  })

  test("a row installs unchanged when nothing it names is carried", () => {
    expect(remapTriggerConditions([unpinned], {}).conditions).toEqual([
      unpinned,
    ])
  })

  test("counts the rows that pin something for the publisher's warning", () => {
    expect(
      countRowsWithUnshippedReferences([pinnedInbox, pinnedPosts, unpinned], {
        inbox: new Set<string>(),
        channelPost: new Set<string>(),
      }),
    ).toBe(2)
  })
})

describe("leadReceived rows", () => {
  const pinned = row("leadReceived", null, { network: "meta", formId: "123" })

  test("a row that pins a form or an ad account is dropped, never widened to any lead", () => {
    const { conditions, dropped } = remapTriggerConditions([pinned], {})
    expect(conditions).toEqual([])
    expect(dropped).toEqual([{ index: 0, kind: "adsLeadScope", id: "123" }])
  })

  test("a row that pins only the network travels as it is", () => {
    const onlyNetwork = row("leadReceived", null, { network: "meta" })
    expect(remapTriggerConditions([onlyNetwork], {}).conditions).toEqual([
      onlyNetwork,
    ])
  })
})
