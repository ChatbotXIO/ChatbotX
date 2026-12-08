import { MAX_RULE_TRIGGER_LABEL_IDS } from "@chatbotx.io/business/ads-conversion/schema"
import { describe, expect, test } from "vitest"
import { triggerIdChunksOf } from "@/features/conversions/lib/rule-trigger-labels"

const ids = (count: number, prefix: string) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`)

describe("triggerIdChunksOf", () => {
  test("ids within the server's cap are one read", () => {
    const chunks = triggerIdChunksOf({
      tagIds: ids(3, "t"),
      keywordIds: [],
      templateIds: ids(1, "m"),
    })

    expect(chunks).toEqual([
      { tagIds: ids(3, "t"), keywordIds: [], templateIds: ["m0"] },
    ])
  })

  test("no ids is still one (empty) read, which the hook then skips", () => {
    expect(
      triggerIdChunksOf({ tagIds: [], keywordIds: [], templateIds: [] }),
    ).toHaveLength(1)
  })

  test("more ids of a kind than the cap are split so no read is refused, and none is lost", () => {
    const tagIds = ids(MAX_RULE_TRIGGER_LABEL_IDS * 2 + 5, "t")
    const keywordIds = ids(MAX_RULE_TRIGGER_LABEL_IDS + 1, "k")

    const chunks = triggerIdChunksOf({ tagIds, keywordIds, templateIds: [] })

    expect(chunks).toHaveLength(3)
    for (const chunk of chunks) {
      expect(chunk.tagIds.length).toBeLessThanOrEqual(
        MAX_RULE_TRIGGER_LABEL_IDS,
      )
      expect(chunk.keywordIds.length).toBeLessThanOrEqual(
        MAX_RULE_TRIGGER_LABEL_IDS,
      )
    }
    expect(chunks.flatMap((chunk) => chunk.tagIds)).toEqual(tagIds)
    expect(chunks.flatMap((chunk) => chunk.keywordIds)).toEqual(keywordIds)
  })
})
