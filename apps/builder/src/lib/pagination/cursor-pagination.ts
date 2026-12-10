import { zodBigintAsString } from "@chatbotx.io/utils"
import { isValidPostgresTimestampWithOffset } from "@chatbotx.io/utils/postgres-timestamp"
import z from "zod"

const REPOSITORY_TIMESTAMP_TEXT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/

/**
 * `createdAtText` is `createdAt` to the microsecond, as the message repository
 * emits it (`YYYY-MM-DDTHH:MM:SS.ffffffZ`). The client controls it and the
 * keyset casts it to `timestamptz`, so only that exact form, naming a real
 * calendar instant, is accepted: any other text (`…T10:00:00+07`, for example,
 * parses to an invalid Date) must fail here rather than as a database error.
 */
const isRepositoryTimestampText = (value: string): boolean =>
  REPOSITORY_TIMESTAMP_TEXT.test(value) &&
  isValidPostgresTimestampWithOffset(value)

export const cursorPagination = z.object({
  direction: z.enum(["next", "prev"]),
  createdAt: z.coerce.date(),
  createdAtText: z.string().refine(isRepositoryTimestampText).optional(),
  id: zodBigintAsString(),
  shardId: z.string().optional(),
})

export type CursorPagination = z.infer<typeof cursorPagination>

export const decodeCursor = (
  cursorStr?: string | null,
): CursorPagination | null => {
  if (!cursorStr) {
    return null
  }

  const buff = Buffer.from(cursorStr, "base64")

  let cursorJSON: unknown
  try {
    cursorJSON = JSON.parse(buff.toString("utf8"))
  } catch {
    // Malformed input (not base64-encoded JSON) — treat like any other
    // invalid cursor rather than letting a raw SyntaxError escape as an
    // unhandled 500. See `toKnownOrpcError`, which only maps
    // `ChatbotXException`/`ORPCError`.
    return null
  }

  const { success, data } = cursorPagination.safeParse(cursorJSON)

  return success ? data : null
}

export const encodeCursor = (cursor: CursorPagination): string =>
  Buffer.from(JSON.stringify(cursor)).toString("base64")
