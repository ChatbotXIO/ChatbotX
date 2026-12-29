import { adsChangeRepository } from "@chatbotx.io/database/repositories/ads-change"
import { z } from "zod"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import { readGoogleNetworkEvents } from "./google-read"
import { metaAccountIdOf, readMetaNetworkEvents } from "./meta-read"
import { type NetworkRead, unavailable } from "./network-read"
import { pageEvents, sortedNewestFirst } from "./paging"
import { admitNetworkHistoryRead } from "./read-admission"
import {
  type OwnChangeForHint,
  RELATED_AFTER_MS,
  RELATED_BEFORE_MS,
  relatedChangeIdsOf,
} from "./related"
import {
  type ListNetworkChangesInput,
  type ListNetworkChangesOutput,
  listNetworkChangesInputSchema,
  NETWORK_HISTORY_MAX_WINDOW_DAYS,
  type NetworkChange,
} from "./schema"

const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_WINDOW_DAYS = 7
/** Google keeps 30 days of `change_event`. */
const GOOGLE_RETENTION_DAYS = 30
const OWN_CHANGES_PER_PAGE = 100
const MAX_OWN_CHANGE_PAGES = 3

/** The window and filters a cursor freezes: every page of one listing reads the same window. */
const cursorSchema = z.object({
  n: z.string(),
  a: z.string().nullable(),
  f: z.number().int(),
  t: z.number().int(),
  b: z.number().int(),
})
type Cursor = z.infer<typeof cursorSchema>

const encodeCursor = (cursor: Cursor): string =>
  btoa(JSON.stringify(cursor)).replaceAll("+", "-").replaceAll("/", "_")

function decodeCursor(raw: string): Cursor {
  try {
    return cursorSchema.parse(
      JSON.parse(atob(raw.replaceAll("-", "+").replaceAll("_", "/"))),
    )
  } catch {
    throw new ChatbotXException("The cursor is not valid", "invalidCursor", 422)
  }
}

type Window = { from: Date; to: Date; before: Date }

function resolveWindow(input: ListNetworkChangesInput, now: Date): Window {
  const cursor = input.cursor ? decodeCursor(input.cursor) : null
  if (
    cursor &&
    (cursor.n !== input.network ||
      cursor.a !== (input.adAccountId ?? null) ||
      cursor.b > cursor.t ||
      cursor.b <= cursor.f)
  ) {
    throw new ChatbotXException(
      "The cursor belongs to another listing",
      "invalidCursor",
      422,
    )
  }
  const to = cursor
    ? new Date(cursor.t)
    : new Date(
        Math.min(
          input.to ? Date.parse(input.to) : now.getTime(),
          now.getTime(),
        ),
      )
  const from = cursor
    ? new Date(cursor.f)
    : new Date(
        input.from
          ? Date.parse(input.from)
          : to.getTime() - DEFAULT_WINDOW_DAYS * DAY_MS,
      )
  if (!(from.getTime() < to.getTime())) {
    throw new ChatbotXException(
      "The window is empty: `from` must be before `to`",
      "windowEmpty",
      422,
    )
  }
  const maxDays = NETWORK_HISTORY_MAX_WINDOW_DAYS[input.network]
  if (to.getTime() - from.getTime() > maxDays * DAY_MS) {
    throw new ChatbotXException(
      `The window is longer than ${maxDays} days, the most ${input.network} can be asked for at once`,
      "windowTooLong",
      422,
    )
  }
  if (
    input.network === "google" &&
    from.getTime() < now.getTime() - GOOGLE_RETENTION_DAYS * DAY_MS
  ) {
    throw new ChatbotXException(
      `Google keeps ${GOOGLE_RETENTION_DAYS} days of changes: \`from\` is older`,
      "windowTooOld",
      422,
    )
  }
  return { from, to, before: new Date(cursor ? cursor.b : to.getTime()) }
}

/** Our own changes around the events' times, to offer `possibleRelatedChangeIds`; a failed read offers none. */
async function loadOwnChangesNear(
  workspaceId: string,
  input: ListNetworkChangesInput,
  events: readonly NetworkChange[],
): Promise<OwnChangeForHint[]> {
  const first = events.at(-1)
  const last = events.at(0)
  if (!(first && last)) {
    return []
  }
  const own: OwnChangeForHint[] = []
  let after: { id: string } | undefined
  try {
    for (let page = 0; page < MAX_OWN_CHANGE_PAGES; page++) {
      const rows = await adsChangeRepository.listChanges({
        workspaceId,
        network: input.network,
        // Meta has many accounts; Google's one connected account is compared in `relatedChangeIdsOf`.
        ...(input.network === "meta" && input.adAccountId !== undefined
          ? { adAccountKey: metaAccountIdOf(input.adAccountId) }
          : {}),
        ...(input.level === undefined ? {} : { level: input.level }),
        ...(input.objectId === undefined ? {} : { objectKey: input.objectId }),
        from: new Date(Date.parse(first.occurredAt) - RELATED_AFTER_MS),
        to: new Date(Date.parse(last.occurredAt) + RELATED_BEFORE_MS + 1000),
        limit: OWN_CHANGES_PER_PAGE + 1,
        ...(after ? { after } : {}),
      })
      own.push(...rows.slice(0, OWN_CHANGES_PER_PAGE))
      const lastRow = rows[OWN_CHANGES_PER_PAGE - 1]
      if (rows.length <= OWN_CHANGES_PER_PAGE || !lastRow) {
        break
      }
      after = { id: lastRow.id }
    }
  } catch (err) {
    logger.warn(
      { err, workspaceId },
      "Ads network history: own changes unreadable",
    )
    return []
  }
  return own
}

async function readNetwork(
  workspaceId: string,
  input: ListNetworkChangesInput,
  window: Window,
): Promise<NetworkRead> {
  const admission = await admitNetworkHistoryRead({
    workspaceId,
    network: input.network,
  })
  if (!admission.admitted) {
    return unavailable(
      admission.reason === "workspaceLimit"
        ? "throttled"
        : "providerUnavailable",
      admission.retryAfterSeconds,
    )
  }
  const shared = {
    workspaceId,
    from: window.from,
    to: window.before,
    level: input.level,
    objectId: input.objectId,
  }
  try {
    if (input.network === "meta") {
      if (input.adAccountId === undefined) {
        throw new ChatbotXException(
          "`adAccountId` is required for Meta",
          "adAccountRequired",
          422,
        )
      }
      return await readMetaNetworkEvents({
        ...shared,
        adAccountId: input.adAccountId,
      })
    }
    return await readGoogleNetworkEvents({
      ...shared,
      adAccountId: input.adAccountId,
    })
  } catch (err) {
    if (err instanceof ChatbotXException) {
      throw err
    }
    logger.warn(
      { err, workspaceId, network: input.network },
      "Ads network history read failed",
    )
    return unavailable("providerUnavailable")
  }
}

const withoutPeople = (event: NetworkChange): NetworkChange => ({
  ...event,
  actor: null,
})

/**
 * `ads.listNetworkChanges`: what the network itself reports as changed in an
 * ad account, newest first. Read live every call (nothing is copied or
 * cached), through the workspace's read admission and the network's own gates.
 * Network events only: our own record is `ads.listChanges`, paged on its own;
 * an event carries `possibleRelatedChangeIds` as a hint, never a merge.
 * A read that fails is `coverage.unavailable`, never an empty list.
 */
export async function listAdsNetworkChanges(
  raw: ListNetworkChangesInput & { workspaceId: string },
  options: { canSeePeople: boolean; now?: Date },
): Promise<ListNetworkChangesOutput> {
  const { workspaceId, ...rest } = raw
  const input = listNetworkChangesInputSchema.parse(rest)
  const window = resolveWindow(input, options.now ?? new Date())
  const read = await readNetwork(workspaceId, input, window)
  const peopleHidden = !options.canSeePeople
  if (read.status === "unavailable") {
    return {
      events: [],
      coverage: {
        state: "unavailable",
        reason: read.reason,
        ...(read.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: read.retryAfterSeconds }),
      },
      peopleHidden,
      // A page that could not be read is asked again with the SAME cursor: earlier pages are never read twice.
      nextCursor: input.cursor ?? null,
    }
  }
  // A cut list that cannot be continued is returned whole (all there is), never trimmed to a page that cannot be followed.
  const paged = read.cannotContinue
    ? {
        page: sortedNewestFirst(read.events),
        nextBeforeMs: null,
        partial: true,
      }
    : pageEvents({
        events: read.events,
        floorMs: read.floorMs,
        isFloorSaturated: read.isFloorSaturated ?? false,
        limit: input.limit,
      })
  const own = await loadOwnChangesNear(workspaceId, input, paged.page)
  const events = paged.page.map((event) => {
    const related = {
      ...event,
      possibleRelatedChangeIds: relatedChangeIdsOf(event, own),
    }
    return peopleHidden ? withoutPeople(related) : related
  })
  const hasMore =
    paged.nextBeforeMs !== null &&
    paged.nextBeforeMs > window.from.getTime() &&
    !read.cannotContinue
  return {
    events,
    coverage:
      paged.partial || read.cannotContinue
        ? { state: "partial", reason: "tooManyChanges" }
        : { state: "complete" },
    peopleHidden,
    nextCursor:
      hasMore && paged.nextBeforeMs !== null
        ? encodeCursor({
            n: input.network,
            a: input.adAccountId ?? null,
            f: window.from.getTime(),
            t: window.to.getTime(),
            b: paged.nextBeforeMs,
          })
        : null,
  }
}
