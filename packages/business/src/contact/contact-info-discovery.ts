import type { contactInfoDiscoveryStateSchema } from "@chatbotx.io/database/partials"
import type { z } from "zod"
import {
  type ExtractedContactInfo,
  extractContactInfo,
} from "./extract-contact"

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The one rule for finding a phone number / email in a contact's message
 * history, shared by every channel's history read.
 *
 * - `windowMs`: messages newer than this are the "stored" window.
 * - `alwaysReadNewest`: the newest content rows count as inside the window even
 *   when older than it (a conversation with no recent activity still shows).
 * - `pagesPastWindow`: provider pages read for discovery once the window is
 *   crossed (the crossing page is the first of them).
 */
export const CONTACT_INFO_DISCOVERY = {
  windowMs: 90 * DAY_MS,
  pagesPastWindow: 10,
  alwaysReadNewest: 100,
} as const

/** Which fields the contact still lacks. A field that is not a gap is never read. */
export type ContactInfoGaps = { phoneNumber: boolean; email: boolean }

/** One provider row, in provider order (newest first), before dedupe or unsupported filtering. */
export type DiscoveryRow = {
  createdAt: Date | null
  text: string | null
  /** The row's author is the contact (never the business or an unknown author). */
  fromCustomer: boolean
  /** A row with nothing to show is ignored: it neither counts nor is read. */
  hasContent: boolean
}

/** Serializable: it lives in a checkpoint between jobs (the schema is owned by the database package). */
export type ContactInfoDiscoveryState = z.infer<
  typeof contactInfoDiscoveryStateSchema
>

export const initialDiscoveryState = (): ContactInfoDiscoveryState => ({
  contentRowsSeen: 0,
  pastWindow: false,
  pagesPastWindow: 0,
  found: {},
})

type ReadDiscoveryPageResult = {
  state: ContactInfoDiscoveryState
  /** Only the fields this page found: what the caller writes. */
  newlyFound: ExtractedContactInfo
  /** False once discovery is past the window and found everything it needs or used its pages. */
  wantsMore: boolean
}

/**
 * One transition per fetched provider page (empty pages included). Pure: the
 * caller keeps `state` and advances it only after it stored `newlyFound`.
 *
 * - `ceiling`: rows at or before it were handled by an earlier run; they are not
 *   read, and they mark the window as crossed.
 * - A row older than `cutoff` crosses the window only after
 *   `alwaysReadNewest` content rows.
 * - Once the page budget past the window is used, further pages read nothing: a
 *   caller that walks the whole thread anyway (for storage) stops discovering.
 * - Within a page the newest customer value wins; a value found on an earlier
 *   page is never replaced.
 */
export const readDiscoveryPage = (input: {
  state: ContactInfoDiscoveryState
  rows: DiscoveryRow[]
  cutoff: Date
  ceiling?: Date | null
  gaps: ContactInfoGaps
  defaultCountry: string | null
}): ReadDiscoveryPageResult => {
  const { state, rows, cutoff, ceiling, gaps, defaultCountry } = input
  if (
    state.pastWindow &&
    state.pagesPastWindow >= CONTACT_INFO_DISCOVERY.pagesPastWindow
  ) {
    return { state, newlyFound: {}, wantsMore: false }
  }
  let { contentRowsSeen, pastWindow } = state
  const newlyFound: ExtractedContactInfo = {}
  const found: ExtractedContactInfo = { ...state.found }
  const stillNeeds = () => ({
    phoneNumber: gaps.phoneNumber && !found.phoneNumber,
    email: gaps.email && !found.email,
  })

  for (const row of rows) {
    if (!row.hasContent) {
      continue
    }
    contentRowsSeen += 1

    if (row.createdAt && ceiling && row.createdAt <= ceiling) {
      pastWindow = true
      continue
    }

    const needs = stillNeeds()
    if (row.fromCustomer && row.text && (needs.phoneNumber || needs.email)) {
      const extracted = extractContactInfo(row.text, defaultCountry, {
        skipPhone: !needs.phoneNumber,
        skipEmail: !needs.email,
      })
      if (extracted.phoneNumber && needs.phoneNumber) {
        found.phoneNumber = extracted.phoneNumber
        newlyFound.phoneNumber = extracted.phoneNumber
      }
      if (extracted.email && needs.email) {
        found.email = extracted.email
        newlyFound.email = extracted.email
      }
    }

    if (
      row.createdAt &&
      row.createdAt < cutoff &&
      contentRowsSeen > CONTACT_INFO_DISCOVERY.alwaysReadNewest
    ) {
      pastWindow = true
    }
  }

  const pagesPastWindow = pastWindow
    ? state.pagesPastWindow + 1
    : state.pagesPastWindow
  const needsMore = stillNeeds()
  const wantsMore =
    !pastWindow ||
    ((needsMore.phoneNumber || needsMore.email) &&
      pagesPastWindow < CONTACT_INFO_DISCOVERY.pagesPastWindow)

  return {
    state: { contentRowsSeen, pastWindow, pagesPastWindow, found },
    newlyFound,
    wantsMore,
  }
}
