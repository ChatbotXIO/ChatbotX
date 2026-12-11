// @vitest-environment node

/**
 * The query plans of the source filters on a seeded workspace, inside a
 * transaction that is rolled back (nothing is left behind). Every `EXISTS` on
 * the activity store must be served by one of its indexes and pruned to the
 * workspace's single hash partition: the primary key for a contact's own
 * activity, the reverse reference index when the planner starts from the
 * references. Runs only against an explicitly configured local database after
 * the approved migrations have been applied.
 */

import { createId } from "@chatbotx.io/utils"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { type DatabaseClient, db, sql } from "../../src/client"
import { reviewRepository } from "../../src/repositories"
import type { PostThreadKey } from "../../src/repositories/channel-post/comments"
import {
  buildInboxListWhere,
  type InboxListFilters,
  inboxListOrderStrategies,
} from "../../src/repositories/conversation/inbox-list"
import { conversationModel } from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const CONTACTS = 60_000
/** Ad ids that 1% of the contacts hold together (the most `all` can match). */
const SEQ_SCAN_ON_STORE = /Seq Scan on "ContactActivity/
const STORE_INDEX =
  /ContactActivity_p\d+_(pkey|workspaceId_activityType_referenceType_\w*idx)/
const SUBPLAN = /SubPlan/
const SEQ_SCAN_ON_CONVERSATION = /Seq Scan on "Conversation"/
/** The review threads' partial indexes, one per list order (`recentActivity`, `waitingLongest`). */
const REVIEW_THREAD_INDEX =
  /Conversation_workspaceId_(lastActivityAt|contactRepliedAt)_id_review_idx/
const REVIEW_LIST_INDEX = /Review_workspaceId_createdAt_id_idx/
const STORE_PARTITION = /"ContactActivity_p\d+"/g
const GROUP_FIRST_AD = 30_001
/** Held by five contacts; `ABSENT_AD` by nobody. */
const RARE_AD = 888_888
const ABSENT_AD = 777_777
/** 50 pages of 2% of the contacts each, 20 parameters of 5%; one rare page and parameter of 10 contacts. */
const FIRST_PAGE = 40_001
const RARE_PAGE = 41_001
const FIRST_PARAM = 50_001
const RARE_PARAM = 51_001
/** 100 posts, 10% of the contacts hold a private reply from one of them. */
const FIRST_POST = 60_001
const PAGE_SIZE = 51
/** Contact ranks (by id) of the selective, oldest-active matches. */
const RARE_TAG_FIRST = 10_001
const RARE_NAME_RANK = 10_011
const RARE_COUNTRY_FIRST = 10_021
const FIVE_YEARS_SECONDS = 157_680_000
const OLD_POST = "plan-post-old"
const OLD_POST_FIRST = 10_051
const BUSY_POST = "plan-post-busy"
const BUSY_POST_FIRST = 11_001
/** 2,000 reviews of one inbox, each with its reviewer's thread; the first one also has 3,000 commenter threads. */
const REVIEWS = 2000
const COMMENTERS = 3000
/** Five negative reviews, no review without a recommendation, the rest positive. */
const RARE_NEGATIVE = 5

const reference = (id: number) => ({
  parentReferenceId: "0",
  referenceId: String(id),
})

describe.skipIf(!databaseUrl)("inbox source filter query plans", () => {
  let client: Client
  let workspaceId: string
  let memberId: string
  let firstReviewId: string
  let rareTagId: string
  let oldPost: PostThreadKey

  /**
   * Selective filters whose few matches are all the OLDEST conversations of the
   * workspace (plus 3,000 recent comment threads on another post), the shape
   * that could tempt the planner to walk the whole `lastActivityAt` index
   * instead of a bitmap + sort.
   */
  const seedSelectiveOldMatches = async (inboxId: string) => {
    const ranked = (first: number, last: number) =>
      `SELECT "id", rn FROM (SELECT "id", row_number() OVER (ORDER BY "id") rn
         FROM "Contact" WHERE "workspaceId" = $1) r WHERE rn BETWEEN ${first} AND ${last}`
    const makeOld = (first: number, last: number) =>
      client.query(
        `UPDATE "Conversation" SET "lastActivityAt" = now() - interval '5 years'
         WHERE "workspaceId" = $1 AND "sourceId" IS NULL
           AND "contactId" IN (SELECT "id" FROM (${ranked(first, last)}) x)`,
        [workspaceId],
      )
    rareTagId = createId()
    await client.query(
      `INSERT INTO "Tag" ("id", "name", "workspaceId") VALUES ($1, 'plan-rare', $2)`,
      [rareTagId, workspaceId],
    )
    await client.query(
      `INSERT INTO "ContactToTag" ("contactId", "tagId")
       SELECT "id", $2::bigint FROM (${ranked(RARE_TAG_FIRST, RARE_TAG_FIRST + 4)}) c`,
      [workspaceId, rareTagId],
    )
    await makeOld(RARE_TAG_FIRST, RARE_TAG_FIRST + 4)
    await client.query(
      `UPDATE "Contact" SET "firstName" = 'Zyxwvuq', "lastName" = 'Plan'
       WHERE "id" IN (SELECT "id" FROM (${ranked(RARE_NAME_RANK, RARE_NAME_RANK)}) x)`,
      [workspaceId],
    )
    await makeOld(RARE_NAME_RANK, RARE_NAME_RANK)
    await client.query(
      `UPDATE "Contact" SET "country" = 'ZZ'
       WHERE "id" IN (SELECT "id" FROM (${ranked(RARE_COUNTRY_FIRST, RARE_COUNTRY_FIRST + 19)}) x)`,
      [workspaceId],
    )
    await makeOld(RARE_COUNTRY_FIRST, RARE_COUNTRY_FIRST + 19)
    // Comment threads: 20 old ones on the old post, 3,000 recent on a busy one.
    const commentThreads = async (
      post: string,
      first: number,
      last: number,
      ageSeconds: number,
    ) => {
      await client.query(
        `INSERT INTO "ContactInbox"
           ("id", "originalContactId", "contactId", "inboxId", "channel", "source", "sourceId")
         SELECT $3::bigint + rn, c."id", c."id", $2::bigint, 'messenger', 'messenger', $4::text || '-' || c."id"
         FROM (${ranked(first, last)}) c`,
        [workspaceId, inboxId, createId(), post],
      )
      await client.query(
        `INSERT INTO "Conversation" ("id", "workspaceId", "contactId", "sourceId", "lastActivityAt")
         SELECT $3::bigint + rn, $1::bigint, c."id", $2::text,
                now() - interval '${ageSeconds} seconds' - (rn || ' seconds')::interval
         FROM (${ranked(first, last)}) c`,
        [workspaceId, post, createId()],
      )
    }
    await commentThreads(
      OLD_POST,
      OLD_POST_FIRST,
      OLD_POST_FIRST + 19,
      FIVE_YEARS_SECONDS,
    )
    await commentThreads(BUSY_POST, BUSY_POST_FIRST, BUSY_POST_FIRST + 2999, 0)
    oldPost = { externalPostId: OLD_POST, inboxId }
  }

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
    await client.query("BEGIN")
    workspaceId = createId()
    memberId = createId()
    await client.query(`INSERT INTO "User" ("id", "email") VALUES ($1, $2)`, [
      memberId,
      `plan-${memberId}@example.test`,
    ])
    await client.query(
      `INSERT INTO "Workspace" ("id", "name", "ownerId") VALUES ($1, 'plan', $2)`,
      [workspaceId, memberId],
    )
    await client.query(
      `INSERT INTO "Contact" ("id", "workspaceId")
       SELECT $1::bigint + g, $2::bigint FROM generate_series(1, $3) g`,
      [createId(), workspaceId, CONTACTS],
    )
    await client.query(
      `INSERT INTO "Conversation" ("id", "workspaceId", "contactId", "lastActivityAt")
       SELECT "id" + 1000000000000, "workspaceId", "id",
              now() - ("id" % 1000000 || ' seconds')::interval
       FROM "Contact" WHERE "workspaceId" = $1`,
      [workspaceId],
    )
    // 2% of the conversations belong to the member whose scope the plans use.
    await client.query(
      `UPDATE "Conversation" SET "assignedUserId" = $2
       WHERE "workspaceId" = $1 AND "id" % 50 = 0`,
      [workspaceId, memberId],
    )
    // Two of 500 ads per contact, a popular ad for 30% and 50 ads for 1%.
    await client.query(
      `INSERT INTO "ContactActivity"
         ("workspaceId", "contactId", "activityType", "referenceType", "parentReferenceId", "referenceId", "firstOccurredAt")
       SELECT $1::bigint, c."id", 'adClicked', 'ad', 0, v.ref, now()
       FROM "Contact" c,
         LATERAL (VALUES ((c."id" % 500) + 1), (((c."id" / 7) % 500) + 1),
                         (CASE WHEN c."id" % 10 < 3 THEN 9999 END)) v(ref)
       WHERE c."workspaceId" = $1 AND v.ref IS NOT NULL
       ON CONFLICT DO NOTHING`,
      [workspaceId],
    )
    await client.query(
      `INSERT INTO "ContactActivity"
         ("workspaceId", "contactId", "activityType", "referenceType", "parentReferenceId", "referenceId", "firstOccurredAt")
       SELECT $1::bigint, c."id", 'adClicked', 'ad', 0, $2::bigint + g, now()
       FROM "Contact" c, generate_series(1, 50) g
       WHERE c."workspaceId" = $1 AND c."id" % 100 = 0
       ON CONFLICT DO NOTHING`,
      [workspaceId, GROUP_FIRST_AD - 1],
    )
    const insertActivity = (
      type: string,
      referenceType: string,
      reference: string,
      contacts: string,
    ) =>
      client.query(
        `INSERT INTO "ContactActivity"
           ("workspaceId", "contactId", "activityType", "referenceType", "parentReferenceId", "referenceId", "firstOccurredAt")
         SELECT $1::bigint, c."id", '${type}', '${referenceType}', 0, ${reference}, now()
         FROM (${contacts}) c
         ON CONFLICT DO NOTHING`,
        [workspaceId],
      )
    const contactsWhere = (where: string, tail = "") =>
      `SELECT "id" FROM "Contact" WHERE "workspaceId" = $1 AND ${where} ${tail}`
    await insertActivity(
      "adClicked",
      "ad",
      String(RARE_AD),
      contactsWhere("TRUE", 'ORDER BY "id" OFFSET 1000 LIMIT 5'),
    )
    await insertActivity(
      "webPageVisited",
      "webPage",
      `(c."id" / 50) % 50 + ${FIRST_PAGE}`,
      contactsWhere("TRUE"),
    )
    await insertActivity(
      "webPageVisited",
      "webParam",
      `(c."id" / 1000) % 20 + ${FIRST_PARAM}`,
      contactsWhere("TRUE"),
    )
    await insertActivity(
      "webPageVisited",
      "webPage",
      String(RARE_PAGE),
      contactsWhere("TRUE", 'ORDER BY "id" OFFSET 2000 LIMIT 10'),
    )
    await insertActivity(
      "webPageVisited",
      "webParam",
      String(RARE_PARAM),
      contactsWhere("TRUE", 'ORDER BY "id" OFFSET 2005 LIMIT 10'),
    )
    await insertActivity(
      "privateReplyReceived",
      "channelPost",
      `(c."id" / 10) % 100 + ${FIRST_POST}`,
      contactsWhere('"id" % 10 = 0'),
    )
    // Review threads (plan 9.2): each review's own thread, and one review that
    // 3,000 commenters answered; activity staggered, all awaiting a reply.
    firstReviewId = createId()
    const inboxId = createId()
    await client.query(
      `INSERT INTO "Inbox" ("id", "workspaceId", "name", "channel", "sourceId")
       VALUES ($1, $2, 'plan', 'messenger', $3)`,
      [inboxId, workspaceId, `plan-${inboxId}`],
    )
    await client.query(
      `INSERT INTO "Review"
         ("id", "workspaceId", "inboxId", "provider", "providerReviewKey", "recommendation", "createdAt")
       SELECT $1::bigint + g, $2::bigint, $3::bigint, 'facebook', 'plan-review-' || g,
              CASE WHEN g <= $5 THEN 'negative'::"reviewRecommendation" ELSE 'positive'::"reviewRecommendation" END,
              now() - (g || ' seconds')::interval
       FROM generate_series(1, $4) g`,
      [firstReviewId, workspaceId, inboxId, REVIEWS, RARE_NEGATIVE],
    )
    const insertReviewThreads = (
      conversationBase: string,
      firstRank: number,
      lastRank: number,
      reviewRank: string,
    ) =>
      client.query(
        `INSERT INTO "Conversation" ("id", "workspaceId", "contactId", "sourceId", "lastActivityAt", "contactRepliedAt")
         SELECT $1::bigint + r.rn, $2::bigint, r."id",
                'review:' || ($3::bigint + ${reviewRank}),
                now() - (r.rn || ' seconds')::interval,
                now() - (r.rn || ' seconds')::interval
         FROM (SELECT "id", row_number() OVER (ORDER BY "id") rn
               FROM "Contact" WHERE "workspaceId" = $2) r
         WHERE r.rn BETWEEN $4 AND $5`,
        [conversationBase, workspaceId, firstReviewId, firstRank, lastRank],
      )
    await insertReviewThreads(createId(), 1, REVIEWS, "r.rn")
    await insertReviewThreads(
      createId(),
      REVIEWS + 1,
      REVIEWS + COMMENTERS,
      "1",
    )
    await seedSelectiveOldMatches(inboxId)
    // The planner reads statistics, and the new rows have none until analysed.
    for (const table of [
      "Contact",
      "Conversation",
      "ContactActivity",
      "Review",
    ]) {
      await client.query(`ANALYZE "${table}"`)
    }
  }, 120_000)

  afterAll(async () => {
    await client?.query("ROLLBACK")
    await client?.end()
  })

  type Clause = { field: string; first: number; count: number }

  const explain = async (
    clauses: Clause[],
    match: "any" | "all",
    scoped: boolean,
  ): Promise<string> => {
    const where = buildInboxListWhere(
      workspaceId,
      {
        resolution: "all",
        sources: [
          {
            match,
            clauses: clauses.map(({ field, first, count }) => ({
              field,
              references: Array.from({ length: count }, (_, i) =>
                reference(first + i),
              ),
            })),
          },
        ],
      } as InboxListFilters,
      null,
      {
        includeEmailAndPhone: true,
        scopeWhere: scoped ? { assignedUserId: memberId } : undefined,
      },
    )
    const query = db.query.conversationModel
      .findMany({
        where,
        orderBy: inboxListOrderStrategies.recentActivity.orderBy,
        limit: PAGE_SIZE,
      })
      .toSQL()
    const result = await client.query(
      `EXPLAIN (ANALYZE, BUFFERS) ${query.sql}`,
      query.params as unknown[],
    )
    return result.rows.map((row) => row["QUERY PLAN"]).join("\n")
  }

  const expectIndexedInOnePartition = (plan: string) => {
    expect(plan, plan).not.toMatch(SEQ_SCAN_ON_STORE)
    expect(plan, plan).toMatch(STORE_INDEX)
    const partitions = new Set(plan.match(STORE_PARTITION))
    expect(partitions.size).toBe(1)
  }

  const SHAPES = [1, 5, 50].flatMap((count) =>
    (["any", "all"] as const).flatMap((match) =>
      [false, true].flatMap((scoped) => [
        { count, firstAd: 1, match, scoped },
        { count, firstAd: GROUP_FIRST_AD, match, scoped },
      ]),
    ),
  )

  test.each(
    SHAPES,
  )("$match of $count ads from $firstAd (member scope: $scoped) reads the activity store by index in one partition", async ({
    count,
    firstAd,
    match,
    scoped,
  }) => {
    expectIndexedInOnePartition(
      await explain(
        [{ field: "clickedAd", first: firstAd, count }],
        match,
        scoped,
      ),
    )
  })

  const FIELDS = [
    [
      "an ad nobody clicked",
      [{ field: "clickedAd", first: ABSENT_AD, count: 1 }],
    ],
    [
      "an ad five contacts clicked",
      [{ field: "clickedAd", first: RARE_AD, count: 1 }],
    ],
    [
      "an origin ad nobody has",
      [{ field: "originatedFromAd", first: ABSENT_AD, count: 1 }],
    ],
    [
      "one private-reply post",
      [{ field: "privateReplyReceived", first: FIRST_POST, count: 1 }],
    ],
    [
      "five private-reply posts",
      [{ field: "privateReplyReceived", first: FIRST_POST, count: 5 }],
    ],
    ["a page", [{ field: "visitedWebPage", first: FIRST_PAGE, count: 1 }]],
  ] as const

  test.each(
    FIELDS.flatMap(([name, clauses]) =>
      [false, true].map((scoped) => ({ name, clauses, scoped })),
    ),
  )("$name (member scope: $scoped) reads the activity store by index in one partition", async ({
    clauses,
    scoped,
  }) => {
    expectIndexedInOnePartition(await explain([...clauses], "any", scoped))
  })

  const PAGE_AND_PARAM = [
    ["common page and parameter", FIRST_PAGE, FIRST_PARAM, 1],
    ["rare page and parameter", RARE_PAGE, RARE_PARAM, 1],
    ["five pages and five parameters", FIRST_PAGE, FIRST_PARAM, 5],
  ] as const

  test.each(
    PAGE_AND_PARAM.flatMap(([name, page, param, count]) =>
      [false, true].map((scoped) => ({ name, page, param, count, scoped })),
    ),
  )("any of $name (member scope: $scoped) is one EXISTS read by index in one partition", async ({
    page,
    param,
    count,
    scoped,
  }) => {
    const plan = await explain(
      [
        { field: "visitedWebPage", first: page, count },
        { field: "visitedWebParam", first: param, count },
      ],
      "any",
      scoped,
    )

    expectIndexedInOnePartition(plan)
    // An OR of two EXISTS cannot become a semi-join: it shows as two subplans
    // filtering every conversation of the workspace.
    expect(plan, plan).not.toMatch(SUBPLAN)
  })

  const explainSql = async (query: {
    sql: string
    params: unknown[]
  }): Promise<string> => {
    const result = await client.query(
      `EXPLAIN (ANALYZE, BUFFERS) ${query.sql}`,
      query.params,
    )
    return result.rows.map((row) => row["QUERY PLAN"]).join("\n")
  }

  const explainInbox = async (
    filters: InboxListFilters,
    options: {
      order?: keyof typeof inboxListOrderStrategies
      cursor?: Parameters<typeof buildInboxListWhere>[2]
      scoped?: boolean
    } = {},
  ): Promise<string> => {
    const where = buildInboxListWhere(
      workspaceId,
      filters,
      options.cursor ?? null,
      {
        includeEmailAndPhone: true,
        scopeWhere: options.scoped ? { assignedUserId: memberId } : undefined,
      },
    )
    const query = db.query.conversationModel
      .findMany({
        where,
        orderBy:
          inboxListOrderStrategies[options.order ?? "recentActivity"].orderBy,
        limit: PAGE_SIZE,
      })
      .toSQL()
    return await explainSql({
      sql: query.sql,
      params: query.params as unknown[],
    })
  }

  /** The buffers the whole statement touched (hit + read), from the top plan node. */
  const buffersOf = (plan: string): number => {
    const line = plan.split("\n").find((row) => row.includes("Buffers:")) ?? ""
    const count = (name: string) =>
      Number(new RegExp(`${name}=(\\d+)`).exec(line)?.[1] ?? 0)
    return count("hit") + count("read")
  }

  /**
   * A page of review threads walks its order index and probes the contact of
   * each returned row only: 156-325 buffers measured with 5,000 threads, where
   * sorting every thread first read 15,109-20,109.
   */
  const REVIEW_PAGE_BUFFER_BUDGET = 600

  /** A page of `reviews.list` reads about 50 rows by index: 54 buffers measured with 2,000 reviews. */
  const REVIEW_LIST_BUFFER_BUDGET = 300

  describe("review threads (plan 9.2)", () => {
    const review = (extra: InboxListFilters = {}): InboxListFilters => ({
      resolution: "all",
      kind: "review",
      ...extra,
    })
    // The review threads are found by a partial review index, never by
    // reading the workspace's conversations.
    const expectReviewIndex = (plan: string) => {
      expect(plan, plan).not.toMatch(SEQ_SCAN_ON_CONVERSATION)
      expect(plan, plan).toMatch(REVIEW_THREAD_INDEX)
    }
    // ...and walked in the list order, so the LIMIT stops the walk and the
    // contact `blockedAt` probe runs per returned row, not per review thread.
    const expectBoundedReviewPage = (plan: string) => {
      expectReviewIndex(plan)
      expect(buffersOf(plan), plan).toBeLessThan(REVIEW_PAGE_BUFFER_BUDGET)
    }

    test("kind=review, recent activity, walks the review threads in order and stops at the page", async () => {
      expectBoundedReviewPage(await explainInbox(review()))
    })

    test("kind=review within a member's scope never reads the workspace's conversations", async () => {
      // The planner may prefer the member's assigned-conversation index here.
      expect(await explainInbox(review(), { scoped: true })).not.toMatch(
        SEQ_SCAN_ON_CONVERSATION,
      )
    })

    test("kind=review awaiting a reply, oldest first, is bounded", async () => {
      expectBoundedReviewPage(
        await explainInbox(review({ replyState: "unreplied" }), {
          order: "waitingLongest",
        }),
      )
    })

    test("a deep cursor in either order stays bounded", async () => {
      const sortAt = new Date(Date.now() - 1500 * 1000)
      expectBoundedReviewPage(
        await explainInbox(review(), {
          cursor: { order: "recentActivity", sortAt, id: "1" },
        }),
      )
      // Index only: the planner reads the `>` / `=` cursor branches as a
      // BitmapOr and sorts every thread after the cursor (1,496 of them:
      // 4,523 buffers), since it estimates one row.
      expectReviewIndex(
        await explainInbox(review({ replyState: "unreplied" }), {
          order: "waitingLongest",
          cursor: { order: "waitingLongest", sortAt, id: "1" },
        }),
      )
    })

    test.each([
      ["a common recommendation", "positive"],
      ["a rare recommendation", "negative"],
      ["a recommendation nobody has", "unknown"],
    ] as const)("%s still finds the threads by the review index", async (_name, recommendation) => {
      expectReviewIndex(await explainInbox(review({ recommendation })))
    })

    test("the review list is the newest-first index scan, with an inbox restriction and a member scope", async () => {
      const queries: { sql: string; params: unknown[] }[] = []
      const capture = (target: object): object =>
        new Proxy(target, {
          get(object, property) {
            if (property === "then") {
              return (resolve: (rows: unknown[]) => void) => {
                queries.push(
                  (
                    object as {
                      toSQL: () => { sql: string; params: unknown[] }
                    }
                  ).toSQL(),
                )
                resolve([])
              }
            }
            const value = Reflect.get(object, property, object)
            return typeof value === "function"
              ? (...args: unknown[]) => {
                  const result = value.apply(object, args)
                  return typeof result === "object" && result !== null
                    ? capture(result)
                    : result
                }
              : value
          },
        })
      const tx = capture(db) as DatabaseClient
      const inboxRow = await client.query(
        `SELECT "id" FROM "Inbox" WHERE "workspaceId" = $1`,
        [workspaceId],
      )
      const base = { workspaceId, includeDeleted: false, limit: PAGE_SIZE }
      await reviewRepository.list(base, tx)
      await reviewRepository.list(
        {
          ...base,
          inboxIds: [String(inboxRow.rows[0]?.id)],
          recommendation: "negative",
        },
        tx,
      )
      await reviewRepository.list(
        {
          ...base,
          memberScope: sql`(${conversationModel.assignedUserId} = ${memberId})`,
        },
        tx,
      )

      for (const query of queries) {
        const plan = await explainSql(query)
        expect(plan, plan).not.toMatch(SEQ_SCAN_ON_CONVERSATION)
        expect(buffersOf(plan), plan).toBeLessThan(REVIEW_LIST_BUFFER_BUDGET)
      }
      expect(queries).toHaveLength(3)
      expect(
        await explainSql(queries[0] as { sql: string; params: unknown[] }),
      ).toMatch(REVIEW_LIST_INDEX)
    })
  })

  /**
   * `recentActivity` orders by `lastActivityAt DESC, id DESC` so a btree can
   * return rows in order and stop at the LIMIT. A selective filter whose
   * matches are all old must not make the planner walk the whole workspace
   * index: compare with the bitmap + sort plan (index scans disabled, for
   * evidence only).
   */
  describe("selective filters matching only the oldest conversations", () => {
    const open: InboxListFilters = { resolution: "open" }
    /**
     * Measured with 60,000 conversations: the index plan reads 36-4,820
     * buffers, the forced bitmap + sort 36-9,273; walking the whole order
     * index would read more than 10,000. The slack absorbs planner noise.
     */
    const SELECTIVE_BUFFER_SLACK = 1.5
    const SELECTIVE_BUFFER_HEADROOM = 300
    const PLAIN_PAGE_BUFFER_BUDGET = 600

    const withoutIndexScans = async (run: () => Promise<string>) => {
      await client.query("SET LOCAL enable_indexscan = off")
      await client.query("SET LOCAL enable_indexonlyscan = off")
      try {
        return await run()
      } finally {
        await client.query("SET LOCAL enable_indexscan = on")
        await client.query("SET LOCAL enable_indexonlyscan = on")
      }
    }

    const cases: [string, () => InboxListFilters][] = [
      ["a rare tag", () => ({ ...open, tagIds: [rareTagId], tagMatch: "any" })],
      [
        "a keyword matching one contact",
        () => ({ ...open, keyword: "zyxwvuq" }),
      ],
      [
        "the post of a few old comment threads",
        () => ({ ...open, posts: [oldPost] }),
      ],
      [
        "a contact filter matching few contacts",
        () => ({
          ...open,
          contactFilter: {
            operator: "and",
            conditions: [{ field: "country", operator: "eq", value: "ZZ" }],
          },
        }),
      ],
    ]

    test.each(
      cases.flatMap(([name, filters]) =>
        [false, true].map((scoped) => ({ name, filters, scoped })),
      ),
    )("$name (member scope: $scoped) is not far costlier than a bitmap + sort", async ({
      filters,
      scoped,
    }) => {
      const plan = await explainInbox(filters(), { scoped })
      const forced = await withoutIndexScans(() =>
        explainInbox(filters(), { scoped }),
      )
      expect(buffersOf(plan), plan).toBeLessThan(
        buffersOf(forced) * SELECTIVE_BUFFER_SLACK + SELECTIVE_BUFFER_HEADROOM,
      )
    })

    test.each([
      ["the plain direct list", { ...open, kind: "direct" }],
      ["the all-open list", open],
    ] as const)("%s walks the order index and stops at the page", async (_name, filters) => {
      const plan = await explainInbox({ ...filters })
      expect(plan, plan).not.toMatch(SEQ_SCAN_ON_CONVERSATION)
      expect(buffersOf(plan), plan).toBeLessThan(PLAIN_PAGE_BUFFER_BUDGET)
    })
  })
})
