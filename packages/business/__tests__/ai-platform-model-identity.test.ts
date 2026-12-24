import {
  platformAiModelNameSchema,
  platformAiProviderModelSchema,
} from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import {
  catalogFromEntries,
  providerModelKey,
  retiringModelDate,
} from "../src/ai-platform/catalog"
import { planEntryEdits } from "../src/ai-platform/model-service"
import { AiPlatformError } from "../src/ai-platform/types"
import { entry } from "./helpers/ai-platform-entries"

const now = Date.parse("2026-12-19T00:00:00Z")
describe("model retirement policy", () => {
  test("hides a shutdown in the next 30 days and one already past", () => {
    expect(retiringModelDate("2027-01-06", now)).toBe("2027-01-06")
    expect(retiringModelDate("2026-11-30", now)).toBe("2026-11-30")
  })
  test("keeps a shutdown further out, and a model with no date", () => {
    expect(retiringModelDate("2027-02-10", now)).toBeUndefined()
    expect(retiringModelDate(null, now)).toBeUndefined()
    expect(retiringModelDate(undefined, now)).toBeUndefined()
  })
  test("the rolling window includes its boundary", () => {
    const boundary = Date.parse("2027-01-06T00:00:00Z") - 30 * 86_400_000
    expect(retiringModelDate("2027-01-06", boundary - 1)).toBeUndefined()
    expect(retiringModelDate("2027-01-06", boundary)).toBe("2027-01-06")
  })
})

describe("editable identity", () => {
  test("the provider key changes while the model id stays the selection id", () => {
    const entries = [
      entry("openai", "stable-model", ["chat"], {
        name: "New name",
        providerModel: "provider/new-model",
      }),
    ]
    expect(providerModelKey(entries, "stable-model")).toBe("provider/new-model")
    expect(providerModelKey(undefined, "stable-model")).toBe("stable-model")
    expect(
      catalogFromEntries([
        entry("openai", "stable-model", ["chat"], {
          providerModel: "provider/new-model",
        }),
      ]).openai.chat,
    ).toEqual(["stable-model"])
  })
  test("names and keys are validated", () => {
    expect(platformAiModelNameSchema.safeParse("").success).toBe(false)
    expect(platformAiProviderModelSchema.safeParse("a b").success).toBe(false)
    expect(platformAiProviderModelSchema.safeParse("a/b:c-1.2_x").success).toBe(
      true,
    )
  })
})

describe("catalogFromEntries", () => {
  test("lists models per capability in position order", () => {
    const catalog = catalogFromEntries([
      entry("openai", "late", ["chat"], { position: 2 }),
      entry("openai", "early", ["chat", "imageInput"], { position: 0 }),
      entry("openai", "middle", ["chat"], { position: 1 }),
      entry("gemini", "g", ["embedding"]),
    ])
    expect(catalog.openai.chat).toEqual(["early", "middle", "late"])
    expect(catalog.openai.imageInput).toEqual(["early"])
    expect(catalog.gemini.embedding).toEqual(["g"])
    expect(catalog.claude).toEqual({})
  })
})

describe("planEntryEdits", () => {
  const before = [
    entry("openai", "a", ["chat"], { position: 0 }),
    entry("openai", "b", ["chat"], { position: 1 }),
    entry("openai", "c", ["chat"], { position: 2 }),
    entry("openai", "embed", ["embedding"], { position: 3 }),
  ]
  const none = { edits: [], order: [], removedModels: [] }

  test("without edits the list is unchanged", () => {
    expect(
      planEntryEdits(before, none).map((own) => [own.model, own.position]),
    ).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
      ["embed", 3],
    ])
  })
  test("orders the listed models first and renumbers positions", () => {
    expect(
      planEntryEdits(before, { ...none, order: ["c", "a"] }).map(
        (own) => own.model,
      ),
    ).toEqual(["c", "a", "b", "embed"])
  })
  test("deleted models leave the list", () => {
    expect(
      planEntryEdits(before, { ...none, removedModels: ["b"] }).map(
        (own) => own.model,
      ),
    ).toEqual(["a", "c", "embed"])
  })
  test("renames a model and changes its provider key, keeping its id", () => {
    const [first] = planEntryEdits(before, {
      ...none,
      edits: [{ model: "a", name: "Alpha", providerModel: "alpha-v2" }],
    })
    expect(first).toMatchObject({
      model: "a",
      name: "Alpha",
      providerModel: "alpha-v2",
    })
  })
  test("refuses an edit or a deletion of a model the owner does not list", () => {
    expect(() =>
      planEntryEdits(before, { ...none, removedModels: ["nope"] }),
    ).toThrow(AiPlatformError)
    expect(() =>
      planEntryEdits(before, {
        ...none,
        edits: [{ model: "nope", name: "x", providerModel: "x" }],
      }),
    ).toThrow(AiPlatformError)
  })
  test("refuses to edit a model that is also deleted", () => {
    expect(() =>
      planEntryEdits(before, {
        edits: [{ model: "a", name: "x", providerModel: "x" }],
        order: [],
        removedModels: ["a"],
      }),
    ).toThrow(AiPlatformError)
  })
  test("the provider key of an embedding model cannot change", () => {
    expect(() =>
      planEntryEdits(before, {
        ...none,
        edits: [{ model: "embed", name: "Embed", providerModel: "other" }],
      }),
    ).toThrow(AiPlatformError)
    expect(
      planEntryEdits(before, {
        ...none,
        edits: [{ model: "embed", name: "Renamed", providerModel: "embed" }],
      }).at(-1)?.name,
    ).toBe("Renamed")
  })
})
