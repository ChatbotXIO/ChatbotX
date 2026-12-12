import type { InboxListOrder } from "@chatbotx.io/database/partials"
import type { InboxListCursor } from "@chatbotx.io/database/repositories"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import z from "zod"
import { decodeCursor, encodeCursor } from "@/lib/pagination"
import { isCursorTimeInRange } from "@/lib/pagination/cursor-validation"

/** An ISO time as JSON carries it; `z.coerce.date()` alone would turn `null` into the epoch. */
const cursorTime = z
  .string()
  .transform((value) => new Date(value))
  .refine(isCursorTimeInRange)

/**
 * The wire form of each order's cursor. `recentActivity` keeps the shape that
 * existed before orders did, byte for byte, so cursors already in the wild
 * still decode; every other order names itself, so a cursor can never be read
 * under the wrong order. `.strict()` makes the shapes mutually exclusive.
 */
const wireCursors: Record<
  InboxListOrder,
  {
    schema: z.ZodType<InboxListCursor>
    encode: (cursor: InboxListCursor) => Record<string, unknown>
  }
> = {
  recentActivity: {
    schema: z
      .object({
        lastActivityAt: cursorTime.nullable(),
        id: zodBigintIdAsString(),
      })
      .strict()
      .transform(({ lastActivityAt, id }) => ({
        order: "recentActivity" as const,
        sortAt: lastActivityAt,
        id,
      })),
    encode: ({ sortAt, id }) => ({ lastActivityAt: sortAt, id }),
  },
  waitingLongest: {
    schema: z
      .object({
        order: z.literal("waitingLongest"),
        contactRepliedAt: cursorTime,
        id: zodBigintIdAsString(),
      })
      .strict()
      .transform(({ contactRepliedAt, id }) => ({
        order: "waitingLongest" as const,
        sortAt: contactRepliedAt,
        id,
      })),
    encode: ({ order, sortAt, id }) => ({
      order,
      contactRepliedAt: sortAt,
      id,
    }),
  },
}

export const encodeInboxCursor = (cursor: InboxListCursor): string =>
  encodeCursor(wireCursors[cursor.order].encode(cursor))

/** `null` when the text is not a cursor of `order` (malformed, or issued for another order). */
export const decodeInboxCursor = (
  encoded: string,
  order: InboxListOrder,
): InboxListCursor | null => decodeCursor(encoded, wireCursors[order].schema)
