// @vitest-environment node

import { describe, expect, test } from "vitest"
import {
  applyPricePreviews,
  type ModelPriceDraft,
  pricePreviewFor,
} from "../src/features/ai-platform/lib/price-preview"

import {
  markupExample,
  sellingPriceUsd,
} from "../src/features/ai-platform/lib/usd"

test("the markup preview and unit prices use the same credit value", () => {
  expect(markupExample(3000)).toEqual({
    cost: 100,
    charged: 130,
    credits: 130_000,
    margin: 30,
  })
  expect(sellingPriceUsd({ type: "embedding", inputPer1M: 130 })).toEqual({
    input: 0.13,
  })
  expect(sellingPriceUsd({ type: "perMinute", perMinute: 7.8 })).toEqual({
    input: 0.0078,
  })
})

const row: ModelPriceDraft & { enabled: boolean } = {
  model: "gpt-5.2",
  embedding: false,
  type: "token",
  input: "",
  output: "",
  perCall: "",
  enabled: false,
}
const suggestion = {
  model: row.model,
  pricing: {
    type: "token" as const,
    inputMicroUsdPer1M: 1_750_000,
    outputMicroUsdPer1M: 14_000_000,
  },
  tiered: false,
}

describe("reference price preview", () => {
  test("selects blank prices but never automatically overwrites an entered price", () => {
    expect(pricePreviewFor(row, suggestion)).toMatchObject({
      status: "missing",
      selectedByDefault: true,
    })
    expect(
      pricePreviewFor({ ...row, input: "1.75" }, suggestion),
    ).toMatchObject({ status: "missing", selectedByDefault: true })
    expect(pricePreviewFor({ ...row, input: "2" }, suggestion)).toMatchObject({
      selectedByDefault: false,
    })
    expect(
      pricePreviewFor({ ...row, input: "2", output: "14" }, suggestion),
    ).toMatchObject({ status: "changed", selectedByDefault: false })
    expect(
      pricePreviewFor({ ...row, input: "1.7500", output: "14.00" }, suggestion),
    ).toMatchObject({ status: "same", selectedByDefault: false })
  })
  test("leaves tiered, incompatible or unavailable prices for manual review", () => {
    expect(
      pricePreviewFor(row, { ...suggestion, tiered: true }).selectedByDefault,
    ).toBe(false)
    expect(
      pricePreviewFor({ ...row, type: "perCall" }, suggestion).status,
    ).toBe("missing")
    expect(pricePreviewFor(row, undefined).status).toBe("unavailable")
    expect(
      pricePreviewFor(
        { ...row, type: "perCall" },
        {
          model: row.model,
          pricing: null,
          tiered: false,
          referenceRates: [{ kind: "perMinute", microUsd: 6000 }],
        },
      ),
    ).toMatchObject({
      status: "manual",
      selectedByDefault: false,
      referenceRates: [{ kind: "perMinute", microUsd: 6000 }],
    })
  })
  test("applies only selected rows to the draft while preserving enabled state", () => {
    const other = { ...row, model: "other" }
    const preview = pricePreviewFor(row, suggestion)
    expect(row.input).toBe("")
    expect(applyPricePreviews([row, other], [preview], new Set())).toEqual([
      row,
      other,
    ])
    expect(
      applyPricePreviews([row, other], [preview], new Set([row.model])),
    ).toEqual([{ ...row, input: "1.75", output: "14" }, other])
    expect(row.input).toBe("")
  })
  test("embedding suggestions set only their input price", () => {
    const embedding = {
      ...row,
      embedding: true,
      model: "embed",
      output: "untouched",
    }
    const preview = pricePreviewFor(embedding, {
      model: "embed",
      tiered: false,
      pricing: { type: "embedding", inputMicroUsdPer1M: 100_000 },
    })
    expect(
      applyPricePreviews([embedding], [preview], new Set(["embed"]))[0],
    ).toEqual({ ...embedding, input: "0.1" })
  })
})

test("an explicit selection switches an existing image call price to input/output token prices", () => {
  const image: ModelPriceDraft = {
    ...row,
    model: "image",
    type: "perCall",
    perCall: "0.05",
  }
  const preview = pricePreviewFor(image, { ...suggestion, model: "image" })
  expect(preview).toMatchObject({ status: "changed", selectedByDefault: false })
  expect(applyPricePreviews([image], [preview], new Set())).toEqual([image])
  expect(
    applyPricePreviews([image], [preview], new Set(["image"]))[0],
  ).toMatchObject({ type: "token", input: "1.75", output: "14" })
})

test("minute suggestions need explicit selection to replace a saved call rate", () => {
  const draft = {
    ...row,
    model: "gpt-transcribe",
    type: "perCall" as const,
    perCall: "0.01",
  }
  const preview = pricePreviewFor(draft, {
    model: draft.model,
    pricing: { type: "perMinute", microUsdPerMinute: 4500 },
    tiered: false,
  })
  expect(preview.selectedByDefault).toBe(false)
  expect(applyPricePreviews([draft], [preview], new Set())).toEqual([draft])
  expect(
    applyPricePreviews([draft], [preview], new Set([draft.model])),
  ).toMatchObject([{ type: "perMinute", perCall: "0.0045", enabled: false }])
})
