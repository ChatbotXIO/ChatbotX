import { sha256Hex } from "@chatbotx.io/utils/crypto"
import type { z } from "zod"
import { ConversionsRequestError } from "./errors"

/** A versioned base64url JSON page cursor. The schema carries the version literal, so an old cursor is rejected, not misread. */
export const encodeCursor = (cursor: object): string =>
  Buffer.from(JSON.stringify(cursor)).toString("base64url")

export function decodeCursor<TSchema extends z.ZodType>(
  raw: string,
  schema: TSchema,
): z.output<TSchema> {
  try {
    return schema.parse(
      JSON.parse(Buffer.from(raw, "base64url").toString("utf8")),
    )
  } catch {
    throw new ConversionsRequestError("invalidCursor")
  }
}

/** What a cursor is bound to: the request's range and filters, so a page asked with others is rejected, not silently re-based. */
export const hashFilters = async (parts: unknown[]): Promise<string> =>
  (await sha256Hex(JSON.stringify(parts))).slice(0, 16)
