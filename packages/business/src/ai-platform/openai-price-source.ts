import { platformAiPricingSchema } from "@chatbotx.io/database/partials"
import { capabilitiesOf, modelsOf } from "./catalog"
import type {
  PlatformAiPriceSuggestion,
  PlatformAiReferenceRate,
} from "./price-suggestion-types"
import type { PlatformAiCatalog } from "./types"

export const OPENAI_PRICING_URL =
  "https://developers.openai.com/api/docs/pricing"
export const OPENAI_PRICING_SOURCE_URL = `${OPENAI_PRICING_URL}.md`

const DOLLAR_AMOUNT = /^\$(\d{1,7})(?:\.(\d{1,6}))?$/
const MODEL_ID = /^`?([a-z0-9][a-z0-9.-]*)`?(?:\s+\([^)]*\))?$/
const TABLE_SEPARATOR = /^[-:\s]+$/
const LINE_BREAK = /\r?\n/
const STANDARD_HEADING = /^### Standard pricing data\s*$/m
const NEXT_HEADING = /^### /m
const BATCH_HEADING = /^Batch\s*$/m
const FAST_HEADING = /^Fast\s*$/m
const OTHER_SPEED = /^(?:Fast|Ultrafast|Batch|Flex)\s*$/m

type TableRow = Record<string, string>

const dollars = (value: string | undefined): number | undefined => {
  const match = value?.match(DOLLAR_AMOUNT)
  if (!match) {
    return
  }
  return Number(match[1]) * 1_000_000 + Number((match[2] ?? "").padEnd(6, "0"))
}

const section = (markdown: string, start: string, end: string): string => {
  const marker = `<a id="${start}"></a>`
  const from = markdown.indexOf(marker)
  const to = markdown.indexOf(`<a id="${end}"></a>`, from + marker.length)
  if (from < 0 || to < 0) {
    throw new Error("OpenAI pricing document structure changed")
  }
  return markdown.slice(from + marker.length, to)
}

/** Read only explicitly headed tables, never a dollar amount in prose. */
const tableRows = (markdown: string): TableRow[] => {
  let headers: string[] = []
  const rows: TableRow[] = []
  for (const line of markdown.split(LINE_BREAK)) {
    if (!(line.startsWith("|") && line.endsWith("|"))) {
      headers = []
      continue
    }
    const cells = line
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim())
    if (cells.includes("Model")) {
      headers = cells.map((cell) => cell.toLowerCase())
    } else if (
      headers.length === cells.length &&
      !cells.every((cell) => TABLE_SEPARATOR.test(cell))
    ) {
      rows.push(
        Object.fromEntries(
          headers.map((header, index) => [header, cells[index]]),
        ),
      )
    }
  }
  return rows
}

const addRate = (
  rates: PlatformAiReferenceRate[],
  kind: PlatformAiReferenceRate["kind"],
  cell: string | undefined,
) => {
  const microUsd = dollars(cell)
  if (microUsd !== undefined) {
    rates.push({ kind, microUsd })
  }
}

const modelIdOf = (cell: string): string | undefined =>
  cell === "Whisper" ? "whisper-1" : cell.match(MODEL_ID)?.[1]

/**
 * The official Markdown includes every row behind "All models" on the web
 * page. Select Standard explicitly so Fast/Batch/Flex cannot overwrite it.
 * Multimodal rates stay in original units; they are not fixed call prices.
 */
export const parseOpenAiPriceSuggestions = (
  markdown: string,
  catalog: PlatformAiCatalog,
): PlatformAiPriceSuggestion[] => {
  const text = section(markdown, "text-tokens", "image-tokens")
  const standardHeading = STANDARD_HEADING.exec(text)
  if (!standardHeading) {
    throw new Error("OpenAI standard pricing table missing")
  }
  const afterHeading = text.slice(
    standardHeading.index + standardHeading[0].length,
  )
  const boundaries = [
    afterHeading.search(NEXT_HEADING),
    afterHeading.search(OTHER_SPEED),
  ].filter((index) => index >= 0)
  const standardRows = tableRows(
    afterHeading.slice(
      0,
      boundaries.length ? Math.min(...boundaries) : undefined,
    ),
  )
  if (!standardRows.some((row) => row.input || row["short context input"])) {
    throw new Error("OpenAI standard pricing columns changed")
  }
  const byModel = new Map<
    string,
    { rates: PlatformAiReferenceRate[]; tiered: boolean }
  >()
  for (const row of standardRows) {
    const model = modelIdOf(row.model)
    if (!model) {
      continue
    }
    if (byModel.has(model)) {
      throw new Error("OpenAI standard pricing has duplicate model rows")
    }
    const rates: PlatformAiReferenceRate[] = []
    addRate(rates, "input", row["short context input"] ?? row.input)
    addRate(rates, "output", row["short context output"] ?? row.output)
    byModel.set(model, {
      rates,
      tiered: dollars(row["long context input"]) !== undefined,
    })
  }

  const images = section(markdown, "image-generation", "audio").split(
    BATCH_HEADING,
    1,
  )[0]
  const speech = section(
    markdown,
    "transcription-and-speech",
    "audio-perception",
  )
  const specialized = section(
    markdown,
    "specialized-models",
    "built-in-tools",
  ).split(FAST_HEADING, 1)[0]
  for (const row of [
    ...tableRows(images),
    ...tableRows(speech),
    ...tableRows(specialized),
  ]) {
    const model = modelIdOf(row.model)
    if (
      !model ||
      (byModel.has(model) && !row.modality && row.category !== "Embedding")
    ) {
      continue
    }
    const entry = byModel.get(model) ?? { rates: [], tiered: false }
    const modality = row.modality?.toLowerCase()
    if (modality === "image") {
      addRate(entry.rates, "imageInput", row.input)
      addRate(entry.rates, "imageOutput", row.output)
    } else if (modality === "audio") {
      addRate(entry.rates, "audioInput", row.input)
      addRate(entry.rates, "audioOutput", row.output)
    } else if (modality === "text") {
      if (row.input?.endsWith(" / 1M characters")) {
        addRate(
          entry.rates,
          "per1MCharacters",
          row.input.replace(" / 1M characters", ""),
        )
      } else {
        addRate(entry.rates, "textInput", row.input)
        addRate(entry.rates, "textOutput", row.output)
      }
    } else if (row.category === "Embedding") {
      addRate(entry.rates, "input", row.input)
    } else if (row["use case"]) {
      addRate(entry.rates, "audioInput", row["audio input"])
      addRate(entry.rates, "textInput", row["text input"])
      addRate(entry.rates, "textOutput", row["text output"])
      if (row["estimated cost"]?.endsWith(" / minute")) {
        addRate(
          entry.rates,
          "perMinute",
          row["estimated cost"].replace(" / minute", ""),
        )
      }
    }
    byModel.set(model, entry)
  }

  return modelsOf(catalog, "openai").map((model) => {
    const entry = byModel.get(model)
    const capabilities = capabilitiesOf(catalog, "openai", model)
    const image = capabilities.some(
      (capability) =>
        capability === "imageGenerate" || capability === "imageEdit",
    )
    const speech = capabilities.some(
      (capability) =>
        capability === "speechToText" || capability === "textToSpeech",
    )
    let inputKind: PlatformAiReferenceRate["kind"] = "input"
    let outputKind: PlatformAiReferenceRate["kind"] = "output"
    if (image) {
      inputKind = "imageInput"
      outputKind = "imageOutput"
    } else if (speech) {
      inputKind = "audioInput"
      outputKind = capabilities.includes("textToSpeech")
        ? "audioOutput"
        : "textOutput"
    }
    const input = entry?.rates.find((rate) => rate.kind === inputKind)?.microUsd
    const output = entry?.rates.find(
      (rate) => rate.kind === outputKind,
    )?.microUsd
    let candidate: unknown
    if (
      model === "gpt-transcribe" &&
      capabilities.includes("speechToText") &&
      !capabilities.includes("textToSpeech")
    ) {
      candidate = {
        type: "perMinute",
        microUsdPerMinute: entry?.rates.find(
          (rate) => rate.kind === "perMinute",
        )?.microUsd,
      }
    } else if (capabilities.includes("embedding")) {
      candidate = { type: "embedding", inputMicroUsdPer1M: input }
    } else if (
      !capabilities.includes("textToSpeech") &&
      (image || speech || capabilities.includes("chat"))
    ) {
      candidate = {
        type: "token",
        inputMicroUsdPer1M: input,
        outputMicroUsdPer1M: output,
      }
    }
    const validated = platformAiPricingSchema.safeParse(candidate)
    return {
      model,
      pricing: validated.success ? validated.data : null,
      tiered: entry?.tiered ?? false,
      referenceRates: entry?.rates ?? [],
    }
  })
}
