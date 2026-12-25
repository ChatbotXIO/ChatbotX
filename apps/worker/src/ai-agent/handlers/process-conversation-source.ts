import { createHash } from "node:crypto"
import {
  assertPublicUrl,
  conversationEmbeddingService,
} from "@chatbotx.io/business"

import {
  ensureAttachmentStored,
  MediaNotReadyError,
} from "@chatbotx.io/channel-registry/media-hydration"
import { aiConversationSourceStatuses } from "@chatbotx.io/database/partials"
import type { AiConversationSourceWithAttachment } from "@chatbotx.io/database/repositories"
import { createId } from "@chatbotx.io/utils"
import {
  AI_FILES_DEFAULT_CHUNK_SIZE,
  AI_FILES_DEFAULT_OVERLAP_SIZE,
  type AIJobProcessConversationSource,
} from "@chatbotx.io/worker-config"
import { Readability } from "@mozilla/readability"
import { htmlToText } from "html-to-text"
import { parseHTML } from "linkedom"

import { z } from "zod"
import { logger } from "../../lib/logger"
import { withTimeout } from "../../lib/with-timeout"
import { isSupportedDocumentMimeType } from "../lib/mime-utils"
import { extractTextFromFile } from "../lib/text-extractor"

const MAX_DOCUMENT_TEXT_CHARS = 200_000
const MAX_DOCUMENT_CHUNKS = 120
const PARSE_TIMEOUT_MS = 30_000
const URL_FETCH_TIMEOUT_MS = 15_000
const MAX_URL_RESPONSE_BYTES = 500_000
const MAX_REDIRECTS = 3

const urlSourceMetadataSchema = z.object({ url: z.string() })

type TextChunk = {
  content: string
  chunkIndex: number
}

function splitTextIntoChunks(
  text: string,
  chunkSize = AI_FILES_DEFAULT_CHUNK_SIZE,
  overlapSize = AI_FILES_DEFAULT_OVERLAP_SIZE,
): TextChunk[] {
  const chunks: TextChunk[] = []
  if (!text || chunkSize <= 0) {
    return chunks
  }

  let start = 0
  let chunkIndex = 0
  while (start < text.length && chunks.length < MAX_DOCUMENT_CHUNKS) {
    const end = Math.min(start + chunkSize, text.length)
    const piece = text.slice(start, end).trim()
    if (piece.length > 0) {
      chunks.push({
        content: piece,
        chunkIndex,
      })
      chunkIndex += 1
    }

    if (end === text.length) {
      break
    }

    start = Math.max(0, end - overlapSize)
  }

  return chunks
}

function extractReadableText(html: string, url?: string): string {
  try {
    const { document } = parseHTML(html, url ?? "")
    const article = new Readability(document as unknown as Document).parse()
    if (article?.textContent && article.textContent.trim().length > 200) {
      return article.textContent.trim()
    }
  } catch {
    // Readability parse failure — fall back to htmlToText
  }
  return htmlToText(html, { wordwrap: false })
}

function summarizeText(text: string): string {
  return text.slice(0, 500).trim()
}

async function indexText(source: SourceRecord, text: string, url?: string) {
  const chunks = splitTextIntoChunks(text).map((chunk) => ({
    ...chunk,
    id: createId(),
  }))
  await conversationEmbeddingService.index(source, {
    chunks,
    contentHash: createHash("sha256").update(text).digest("hex"),
    summary: summarizeText(text),
    metadata: {
      ...(url ? { url } : {}),
      chunkCount: chunks.length,
      maxChunks: MAX_DOCUMENT_CHUNKS,
      maxTextChars: MAX_DOCUMENT_TEXT_CHARS,
    },
  })
}

type SourceRecord = AiConversationSourceWithAttachment

async function processDocumentSource(source: SourceRecord): Promise<void> {
  if (!(source.attachment && source.attachmentId)) {
    await conversationEmbeddingService.failExtraction(
      source,
      "Attachment not found for document source",
    )
    return
  }

  const attachment = source.attachment

  if (!isSupportedDocumentMimeType(attachment.mimeType)) {
    await conversationEmbeddingService.failExtraction(
      source,
      "Unsupported document mime type",
    )
    return
  }

  try {
    // A lazily-ingested document is still a provider URL: store it now, the
    // extractor reads the object from storage.
    const stored = await ensureAttachmentStored({
      attachmentId: attachment.id,
      workspaceId: source.workspaceId,
      messageCreatedAt: attachment.messageCreatedAt,
      originPath: attachment.originPath,
    })
    if (!stored) {
      await conversationEmbeddingService.failExtraction(
        source,
        "Attachment unavailable for document source",
      )
      return
    }

    const extractedText = await withTimeout(
      extractTextFromFile(stored.originPath, attachment.mimeType),
      PARSE_TIMEOUT_MS,
    )
    const trimmedText = extractedText.slice(0, MAX_DOCUMENT_TEXT_CHARS).trim()

    if (!trimmedText) {
      await conversationEmbeddingService.failExtraction(
        source,
        "Unable to extract readable text from document",
      )
      return
    }

    await indexText(source, trimmedText)
  } catch (error) {
    // Transient: the attachment is not stored yet. Leave the source
    // `processing` and let the job retry rather than failing it for good.
    if (error instanceof MediaNotReadyError) {
      throw error
    }
    logger.error(
      {
        sourceId: source.id,
        conversationId: source.conversationId,
        workspaceId: source.workspaceId,
      },
      "[ai-agent] processDocumentSource failed",
    )

    await conversationEmbeddingService.failExtraction(
      source,
      "Failed to process conversation source",
    )
  }
}

async function fetchSafe(
  url: string,
  signal: AbortSignal,
  redirectsLeft = MAX_REDIRECTS,
): Promise<Response> {
  await assertPublicUrl(url, "URL source")

  const response = await fetch(url, {
    signal,
    redirect: "manual",
    headers: {
      "User-Agent": "ChatbotX-URLContext/1.0",
      Accept: "text/html,text/plain;q=0.9",
    },
  })

  if (response.status >= 300 && response.status < 400) {
    if (redirectsLeft <= 0) {
      throw new Error("Too many redirects")
    }
    const location = response.headers.get("location")
    if (!location) {
      throw new Error("Redirect with no Location header")
    }
    return fetchSafe(new URL(location, url).href, signal, redirectsLeft - 1)
  }

  return response
}

async function fetchHtmlText(url: string): Promise<string> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), URL_FETCH_TIMEOUT_MS)

  try {
    const response = await fetchSafe(url, controller.signal)

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    const contentType = response.headers.get("content-type") ?? ""
    if (
      !(contentType.includes("text/html") || contentType.includes("text/plain"))
    ) {
      throw new Error(`Unsupported content type: ${contentType}`)
    }

    const reader = response.body?.getReader()
    if (!reader) {
      throw new Error("No response body")
    }

    const chunks: Uint8Array[] = []
    let totalBytes = 0

    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (value) {
        totalBytes += value.byteLength
        chunks.push(value)
        if (totalBytes >= MAX_URL_RESPONSE_BYTES) {
          await reader.cancel()
          break
        }
      }
    }

    const combined = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
      combined.set(chunk, offset)
      offset += chunk.byteLength
    }

    return extractReadableText(new TextDecoder().decode(combined), url)
  } finally {
    clearTimeout(timeoutId)
  }
}

async function processUrlSource(source: SourceRecord): Promise<void> {
  const parsedMeta = urlSourceMetadataSchema.safeParse(source.metadata)
  if (!parsedMeta.success) {
    await conversationEmbeddingService.failExtraction(
      source,
      "URL missing in source metadata",
    )
    return
  }

  const { url } = parsedMeta.data

  try {
    const rawText = await withTimeout(fetchHtmlText(url), URL_FETCH_TIMEOUT_MS)
    const trimmedText = rawText.slice(0, MAX_DOCUMENT_TEXT_CHARS).trim()

    if (!trimmedText) {
      await conversationEmbeddingService.failExtraction(
        source,
        "Unable to extract readable text from URL",
      )
      return
    }

    await indexText(source, trimmedText, url)
  } catch {
    logger.error(
      {
        sourceId: source.id,
        conversationId: source.conversationId,
        workspaceId: source.workspaceId,
      },
      "[ai-agent] processUrlSource failed",
    )

    await conversationEmbeddingService.failExtraction(
      source,
      "Failed to process URL source",
    )
  }
}

export async function processConversationSource(
  data: AIJobProcessConversationSource["data"],
) {
  const source = await conversationEmbeddingService.findSource(data.sourceId)

  if (!source) {
    return
  }

  if (source.status !== aiConversationSourceStatuses.enum.pending) {
    return
  }
  if (source.sourceType === "document") {
    await processDocumentSource(source)
  } else if (source.sourceType === "url") {
    await processUrlSource(source)
  }
}
