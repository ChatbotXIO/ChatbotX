import { setTimeout as delay } from "node:timers/promises"
import { generateText, type LanguageModel } from "ai"
import { aiTimeouts, helpTexts, MAX_SUMMARY_LENGTH } from "../../constants"
import { isBillingError, providerErrorFacts } from "../../core/provider-errors"
import type { AIMessage } from "../cache/schema"

type SummaryMessage = Pick<AIMessage, "role" | "content">
type SummaryBudget = { retries: number; deadline: AbortSignal }

// Custom provider IDs have no reliable tokenizer or declared context window.
// Bound the input in UTF-8 bytes and shrink on provider context-limit errors.
const MAX_BATCH_BYTES = 24_000
const MIN_BATCH_BYTES = 1024
const contextLimitPattern =
  /context (?:window|length)|too many (?:input )?tokens|prompt is too long|input token count exceeds/i

function renderMessage(message: SummaryMessage) {
  const content =
    typeof message.content === "string"
      ? message.content
      : message.content
          .map((part) => (part.type === "text" ? part.text : `[${part.type}]`))
          .join(" ")
  return `${message.role}: ${content}`
}

function summaryPrompt(text: string, previous?: string) {
  const prompts = helpTexts.summarizer
  return previous
    ? [
        prompts.previousSummary(previous),
        prompts.latestMessages,
        text,
        prompts.updateSummaryPrompt,
      ].join("\n\n")
    : [prompts.conversationHistory, text, prompts.newSummaryPrompt].join("\n\n")
}

function isContextLimit(error: unknown): boolean {
  const { statusCode, providerCode } = providerErrorFacts(error)
  return (
    statusCode === 413 ||
    providerCode === "context_length_exceeded" ||
    providerCode === "input_too_long" ||
    (statusCode === 400 &&
      error instanceof Error &&
      contextLimitPattern.test(error.message))
  )
}

function isTransient(error: unknown): boolean {
  if (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError")
  ) {
    return true
  }
  const { statusCode } = providerErrorFacts(error)
  return (
    statusCode === 408 ||
    (statusCode === 429 && !isBillingError(error)) ||
    (statusCode !== undefined && statusCode >= 500 && statusCode < 600)
  )
}

async function requestSummary(
  model: LanguageModel,
  prompt: string,
  budget: SummaryBudget,
) {
  for (;;) {
    budget.deadline.throwIfAborted()
    try {
      const { text, finishReason } = await generateText({
        model,
        prompt,
        maxOutputTokens: 1600,
        temperature: 0.3,
        maxRetries: 0,
        abortSignal: AbortSignal.any([
          budget.deadline,
          AbortSignal.timeout(aiTimeouts.aiStep),
        ]),
      })
      if (finishReason && finishReason !== "stop") {
        return ""
      }
      return text.trim()
    } catch (error) {
      if (budget.retries <= 0 || !isTransient(error)) {
        throw error
      }
      const backoff = budget.retries === 2 ? 1000 : 2000
      budget.retries -= 1
      await delay(backoff, undefined, { signal: budget.deadline })
    }
  }
}

// Split at message boundaries where possible. Even a single long message can
// span several requests. Never split a UTF-8 code point.
function batchEnd(bytes: Buffer, start: number, size: number) {
  let end = start + size
  if (end >= bytes.length) {
    return bytes.length
  }
  const newline = bytes.lastIndexOf(10, end - 1)
  if (newline >= start + size / 2) {
    return newline + 1
  }
  while (bytes[end] >= 0x80 && bytes[end] < 0xc0) {
    end -= 1
  }
  return end
}

/** Publish only a complete summary. Failed later batches leave the input intact. */
export async function generateSummary(
  model: LanguageModel,
  messages: SummaryMessage[],
  existing: string | undefined,
  budget: SummaryBudget,
): Promise<string | null> {
  const bytes = Buffer.from(messages.map(renderMessage).join("\n"))
  let previous = existing
  let size = MAX_BATCH_BYTES
  let offset = 0
  while (offset < bytes.length) {
    const end = batchEnd(bytes, offset, size)
    const prompt = summaryPrompt(bytes.toString("utf8", offset, end), previous)
    let text: string
    try {
      text = await requestSummary(model, prompt, budget)
    } catch (error) {
      if (!isContextLimit(error) || end - offset <= MIN_BATCH_BYTES) {
        throw error
      }
      size = Math.ceil((end - offset) / 2)
      continue
    }
    if (text.length > MAX_SUMMARY_LENGTH) {
      text = await requestSummary(
        model,
        helpTexts.summarizer.shortenPrompt(text),
        budget,
      )
    }
    if (!text || text.length > MAX_SUMMARY_LENGTH) {
      return null
    }
    previous = text
    offset = end
  }
  return offset > 0 && previous ? previous : null
}
