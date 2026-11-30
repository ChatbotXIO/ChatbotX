/**
 * Echo detection for Meta webhooks that batch `messaging[]` events in
 * `entry[]` (Messenger, Instagram). Each channel passes its own echo test.
 */

/** Meta's flag on a `messaging[]` / `standby[]` item the business sent. */
export const META_ECHO_FLAG = "is_echo"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const asArray = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : []

/** True for a `messaging[]` / `standby[]` item whose message is an echo. */
export const isMetaMessageEcho = (item: unknown): boolean =>
  isRecord(item) &&
  isRecord(item.message) &&
  item.message[META_ECHO_FLAG] === true

/** Every `messaging[]` / `standby[]` item of an entry. */
const entryItems = (entry: Record<string, unknown>): unknown[] => [
  ...asArray(entry.messaging),
  ...asArray(entry.standby),
]

/**
 * An entry is echo-only when it has no `changes[]` and no entry-level `field`
 * (Instagram comments), and every item passes `isEchoItem`.
 */
const isEchoOnlyEntry = (
  entry: unknown,
  isEchoItem: (item: unknown) => boolean,
): boolean =>
  isRecord(entry) &&
  entry.field === undefined &&
  asArray(entry.changes).length === 0 &&
  entryItems(entry).every(isEchoItem)

/** True when a Meta `entry[]` webhook carries echoes and nothing else. */
export const isMetaEchoOnlyWebhook = (
  payload: unknown,
  isEchoItem: (item: unknown) => boolean,
): boolean => {
  if (!isRecord(payload)) {
    return false
  }
  const entries = asArray(payload.entry)
  return (
    entries.every((entry) => isEchoOnlyEntry(entry, isEchoItem)) &&
    entries.some((entry) => isRecord(entry) && entryItems(entry).length > 0)
  )
}

/** For a channel whose only echoes are `is_echo` messages (Instagram). */
export const isMetaMessageEchoOnlyWebhook = (payload: unknown): boolean =>
  isMetaEchoOnlyWebhook(payload, isMetaMessageEcho)
