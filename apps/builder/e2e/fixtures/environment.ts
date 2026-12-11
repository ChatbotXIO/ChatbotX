import { readFileSync } from "node:fs"
import path from "node:path"

/**
 * What the Playwright config, the fixture scripts and the specs agree on:
 * where the stack is, who signs in, and the names of the seeded records.
 * Everything seeded is namespaced with "E2E" so it cannot be mistaken for real
 * data in a developer's own database.
 */

const LOCAL_HOSTNAMES: ReadonlySet<string> = new Set(["localhost", "127.0.0.1"])

const resolveBaseUrl = (): string => {
  const url = new URL(process.env.E2E_BASE_URL ?? "http://localhost:3123")
  // The suite signs in with a throwaway password: only ever on a local stack.
  if (!LOCAL_HOSTNAMES.has(url.hostname)) {
    throw new Error(
      `E2E_BASE_URL must be localhost or 127.0.0.1 (got ${url.hostname})`,
    )
  }
  return url.origin
}

export const E2E_BASE_URL: string = resolveBaseUrl()

/**
 * The suite runs on the community edition, the repo's documented default
 * (`.env.example`). On the cloud edition a new user has no entitlement (the
 * private quota worker publishes it), so its workspace is frozen and the
 * worker drops its inbound messages.
 */
export const assertCommunityEdition = (): void => {
  if (process.env.NEXT_PUBLIC_EDITION !== "community") {
    throw new Error(
      "Run the E2E fixtures with NEXT_PUBLIC_EDITION=community (see docs/inbox-filters-testing.md)",
    )
  }
}

/** The realtime gateway's own health endpoint (port 1999 unless `PORT` says otherwise). */
export const E2E_REALTIME_HEALTH_URL: string =
  process.env.E2E_REALTIME_HEALTH_URL ?? "http://localhost:1999/health"

const APP_ROOT = path.resolve(import.meta.dirname, "../..")
const AUTH_DIR = path.join(APP_ROOT, "playwright/.auth")

/** Browser session written by the setup project; git-ignored. */
export const AUTH_FILE: string = path.join(AUTH_DIR, "user.json")

/** Ids written by `e2e/fixtures/setup.ts`; git-ignored. */
export const FIXTURE_STATE_FILE: string = path.join(AUTH_DIR, "fixtures.json")

export const E2E_USER = {
  email: "e2e-inbox@chatbotx-e2e.example.test",
  name: "E2E Inbox Owner",
} as const

export const E2E_WORKSPACE_NAME = "E2E Inbox Filters"

/** The workspace's inbox path, the page every spec drives. */
export const inboxPath = (workspaceId: string): string =>
  `/space/${workspaceId}/inbox`

export type ContactKey =
  | "hana"
  | "eve"
  | "ada"
  | "cleo"
  | "ben"
  | "dan"
  | "live"
  | "ivy"
  | "zed"

/**
 * Direct conversations, listed in the order their first message is sent (the
 * oldest unanswered message first decides "Waiting longest").
 *
 * | contact | tags        | assigned | read | replied | order   |
 * | hana    | -           | -        | no   | no      | -       |
 * | eve     | -           | -        | no   | no      | -       |
 * | ada     | alpha, beta | owner    | no   | no      | -       |
 * | cleo    | -           | -        | yes  | no      | -       |
 * | ben     | alpha       | owner    | yes  | yes     | -       |
 * | dan     | beta        | -        | no   | yes (the order confirmation the product sends counts as a reply) | pending |
 * | live    | -           | -        | yes  | yes     | -       |
 * | ivy     | -           | -        | no   | no      | -       |
 * | zed     | -           | -        | no   | no      | -       |
 *
 * `live` is the contact the realtime spec writes as; setup puts it back to
 * "read and replied" before every run.
 *
 * The marker filters read three more states, all set by setup:
 *
 * | contact | state                                                                  |
 * | hana    | her contact has a phone number (`PHONE_NUMBER`): "Has phone"          |
 * | ivy     | her contact has no email (null): "No email"                           |
 * | zed     | her contact's email is the empty string: "No email" too               |
 * | cleo    | bot paused by a member (reason `manual`): "Bot turned off"            |
 * | ada     | bot handed over by a flow (reason `flow`): "Transferred to human"      |
 * | the rest | bot on: "Bot handling"                                               |
 */
export const CONTACT_ORDER: readonly ContactKey[] = [
  "hana",
  "eve",
  "ada",
  "cleo",
  "ben",
  "dan",
  "live",
  "ivy",
  "zed",
]

/**
 * The contact whose `phoneNumber` is set, so "Has phone" has a conversation to
 * match; every other contact has none. Setup writes it on the contact (the
 * filter reads the contact, not a message), without changing the order or the
 * state of the others: she is the oldest conversation.
 */
export const PHONE_CONTACT: ContactKey = "hana"

/** The phone number of the phone contact: a valid Vietnamese mobile number. */
export const PHONE_NUMBER = "0912345678"

/**
 * The contacts without an email, so "No email" has conversations to match:
 * `null` for one, the empty string for the other (both are "no email" to the
 * filter). Every other contact keeps the email that identifies it
 * (`contactEmail`).
 */
export const NO_EMAIL_CONTACTS = {
  ivy: null,
  zed: "",
} as const satisfies Partial<Record<ContactKey, string | null>>

/** The comment thread that is marked as an order, and the one that is not and is the button's to toggle. */
export const MARKED_COMMENTER: RowKey = "fay"
export const UNMARKED_COMMENTER: RowKey = "gus"

export const contactEmail = (key: ContactKey): string =>
  `e2e-inbox-${key}@chatbotx-e2e.example.test`

/**
 * Direct conversations with a provider AI routing state (the Messages menu's
 * AI options), each on its own contact of the Pages inbox, written by setup the
 * way the routing webhooks leave them:
 *
 * | contact  | stored routing                                          | listed under        |
 * | aiOn     | standby, AI role named by the provider, unexpired       | AI handling         |
 * | aiOff    | owned (WhatsApp), we took it back after the agent was confirmed off | AI turned off |
 * | aiBack   | owned, the AI handed it back                            | AI handed over      |
 * | aiGuess  | standby, AI role only inferred                          | none (All only)     |
 * | aiOld    | standby, AI role named, but expired 30 hours ago        | none (All only)     |
 */
export const PROVIDER_AI_THREADS = {
  aiOn: "handling",
  aiOff: "turnedOff",
  aiBack: "handedOver",
  aiGuess: "inferred",
  aiOld: "expired",
} as const

export type ProviderAiKey = keyof typeof PROVIDER_AI_THREADS

/** A conversation row of the list: a direct contact, a comment thread's author or a provider AI thread. */
export type RowKey = ContactKey | "fay" | "gus" | ProviderAiKey

export const contactName = (key: RowKey): string =>
  `E2E ${key.charAt(0).toUpperCase()}${key.slice(1)}`

export const TAGS = { alpha: "e2e-alpha", beta: "e2e-beta" } as const

/**
 * Where the contacts came from, recorded by setup through the services the
 * worker's writers call (a provider cannot be run here):
 *
 * | contact | ad                       | pages                | campaign parameter |
 * | eve     | `ads.one` (Meta, titled) | `pricing` and `home` | `param`            |
 * | cleo    | `ads.two` (Meta, titled) | `home`               | -                  |
 * | ada     | -                        | -                    | - (got a private reply from post one) |
 *
 * Nobody has both ads, and only eve visited both pages, so "A and B" and "A or
 * B" list different rows. Nothing is recorded as an origin (the origin is
 * written from a contact's first message, which carries neither an ad nor a
 * page here), so "Originated from" lists nothing.
 */
export const SOURCES = {
  ads: {
    // The list shows the most recent ad first; distinct instants fix the order of its rows.
    one: {
      id: "120299000000001",
      title: "E2E spring ad",
      occurredAt: "2026-01-02T10:00:00.000Z",
    },
    two: {
      id: "120299000000002",
      title: "E2E summer ad",
      occurredAt: "2026-01-02T10:01:00.000Z",
    },
  },
  pages: {
    pricing: "https://shop.example.com/e2e/pricing",
    home: "https://shop.example.com/e2e/home",
  },
  param: "utm_campaign=e2e-spring",
  /** The page a visitor is on when the web chat opens: both pages above and the parameter come from these two addresses. */
  visitedUrls: {
    eve: [
      "https://shop.example.com/e2e/pricing?utm_campaign=e2e-spring",
      "https://shop.example.com/e2e/home",
    ],
    cleo: ["https://shop.example.com/e2e/home"],
  },
} as const

export const AD_CONTACTS = {
  one: "eve",
  two: "cleo",
} as const satisfies Record<string, ContactKey>

/** The contact that got a private reply from post one. */
export const PRIVATE_REPLY_CONTACT: ContactKey = "ada"

export type PostKey = "one" | "two"

/** Comment conversations: fay writes under post one, gus under post two. */
export const POSTS: Record<PostKey, { caption: string; commenter: string }> = {
  one: { caption: "E2E post one", commenter: "E2E Fay" },
  two: { caption: "E2E post two", commenter: "E2E Gus" },
}

export type ReviewKey =
  | "positive"
  | "negative"
  | "unknown"
  | "commentOnly"
  | "detailsOnly"
  | "deleted"

/**
 * The reviews of `ensureReviewThreads`, by the name the review carries
 * (`reviews.list` shows it as `reviewer.name`; `scripts/inbox-filters-e2e.mjs`
 * finds the rows by it). `commenters` are the people with a thread under the
 * review; `unreplied` threads have a customer message no member answered.
 * `commentOnly` is a review known by a comment alone (no details, no review
 * message); `detailsOnly` was first seen through an edit (details, no review
 * message, no thread); `deleted` was removed by the reviewer.
 */
export const REVIEWS: Record<
  ReviewKey,
  {
    reviewerName: string
    recommendation: "positive" | "negative" | null
    text: string
    commenters: readonly string[]
    unreplied: boolean
  }
> = {
  positive: {
    reviewerName: "E2E Review Positive",
    recommendation: "positive",
    text: "E2E review: great service",
    commenters: ["E2E Review Commenter One", "E2E Review Commenter Two"],
    unreplied: true,
  },
  negative: {
    reviewerName: "E2E Review Negative",
    recommendation: "negative",
    text: "E2E review: too slow",
    commenters: [],
    unreplied: false,
  },
  unknown: {
    reviewerName: "E2E Review Unknown",
    recommendation: null,
    text: "E2E review: no recommendation sent",
    commenters: [],
    unreplied: true,
  },
  commentOnly: {
    reviewerName: "E2E Review Comment Only",
    recommendation: null,
    text: "",
    commenters: ["E2E Review Commenter Three"],
    unreplied: true,
  },
  detailsOnly: {
    reviewerName: "E2E Review Details Only",
    recommendation: "positive",
    text: "E2E review: first seen through an edit",
    commenters: [],
    unreplied: false,
  },
  deleted: {
    reviewerName: "E2E Review Deleted",
    recommendation: "negative",
    text: "",
    commenters: [],
    unreplied: false,
  },
}

export type FixtureState = {
  /**
   * The fixture user's current password, a random one made by setup. Setup
   * sets it on the user every run; this file (git-ignored) is the only place
   * it is kept.
   */
  userPassword: string
  workspaceId: string
  ownerUserId: string
  /** Token of the API channel that carries the inbound messages (never printed). */
  channelToken: string
  /** Workspace token of this run; the specs use it to read or reply as a member. */
  workspaceToken: string
  channelInboxId: string
  productId: string
  orderId: string
}

export const readFixtureState = (): FixtureState =>
  JSON.parse(readFileSync(FIXTURE_STATE_FILE, "utf8")) as FixtureState
