import { channelTypes } from "@chatbotx.io/database/partials"
import {
  createLoader,
  createSerializer,
  parseAsArrayOf,
  parseAsString,
  parseAsStringEnum,
} from "nuqs/server"

/**
 * The Channel / Inbox selection every Analytics section shares. It lives in
 * the URL (`channels`, `inboxIds`; empty = All) so it survives a reload and a
 * switch between sections.
 */
export const sharedFilterParsers = {
  channels: parseAsArrayOf(
    parseAsStringEnum([...channelTypes.options]),
  ).withDefault([]),
  inboxIds: parseAsArrayOf(parseAsString).withDefault([]),
}

/** Reads the shared selection from a page's `searchParams`. */
export const loadSharedFilters = createLoader(sharedFilterParsers)

/** Appends only the shared selection to a section's path. */
export const withSharedFilters = createSerializer(sharedFilterParsers, {
  clearOnDefault: true,
})
