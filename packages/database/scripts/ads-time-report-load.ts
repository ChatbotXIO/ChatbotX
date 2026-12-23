/**
 * Opt-in load gate for the ads time report. Seeds a fake workspace with 5
 * million attribution facts (3.5 million conversation starts, 1.5 million
 * phones, a year of them), times and EXPLAINs the report reads, then removes
 * the facts. It writes to the database in `DATABASE_URL`: run it on a local one.
 *
 *   pnpm --filter @chatbotx.io/database ads:time-report-load [--keep] [--facts=5000000]
 */

import { performance } from "node:perf_hooks"
import { Client } from "pg"
import { db, sql } from "../src/client"
import type { AdsPhoneCountMode } from "../src/partials"
import {
  conversationCountQuery,
  LAST_TOUCH_7D_VERSION,
  phoneCountQuery,
  type TimeReportScope,
} from "../src/repositories/advertising-attribution-fact/repository"

type FactType = "conversationStarted" | "phoneCaptured"

const CHUNK = 500_000
const RUNS = 10
const DAY_MS = 24 * 60 * 60 * 1000

const arg = (name: string): string | undefined =>
  process.argv.find((item) => item.startsWith(`--${name}=`))?.split("=")[1]
const total = Number(arg("facts") ?? 5_000_000)
const keep = process.argv.includes("--keep")
const conversationRows = Math.round(total * 0.7)
const phoneRows = total - conversationRows

const workspaceId = String(
  BigInt(9_200_000_000_000) + BigInt(Date.now()) * BigInt(1000),
)

const url = process.env.DATABASE_URL
if (!url) {
  throw new Error("DATABASE_URL is not set")
}
const client = new Client({ connectionString: url })

const contactsOf = (type: FactType): number =>
  Math.max(
    1,
    Math.round(
      type === "conversationStarted"
        ? conversationRows * 0.43
        : phoneRows * 0.27,
    ),
  )

const insertChunk = async (
  type: FactType,
  offset: number,
  rows: number,
  typeRows: number,
): Promise<void> => {
  // Facts are written in time order (jittered by a day), like the live writers.
  // Conversations: 40% from an ad, 5% retracted, the rest organic, 3.5M facts on
  // 1.5M contacts. Phones: 90% from an ad, 1.5M facts on 400k contacts with one
  // to three ad clicks each. Every value is drawn per row: the inner select
  // cannot be flattened (OFFSET 0), so random() runs once per generated row.
  const adShare = type === "conversationStarted" ? 0.4 : 0.9
  await client.query(
    `INSERT INTO "AdvertisingAttributionFact"
       ("workspaceId","outcomeType","outcomeKey","attributionVersion","outcomeOccurredAt",
        "contactId","contactInboxId","inboxId","channel","state","network","adKey",
        "campaignId","referralEventId","touchAt","revision","computedAt")
     SELECT $1::bigint, $2::"adsOutcomeType", $3 || r.g, $4,
            now() - interval '366 days' + ((r.g::float8 / $10::float8) * 366 + r.jitter) * interval '1 day',
            r.contact, r.contact, 1 + floor(r.inbox * 20)::int,
            (ARRAY['whatsapp','messenger','instagram'])[1 + floor(r.channel * 3)::int],
            r.state::"adsAttributionState",
            CASE WHEN r.state = 'attributed'
                 THEN (ARRAY['meta','meta','meta','meta','google','tiktok'])[1 + floor(r.network * 6)::int] END,
            CASE WHEN r.state = 'attributed' THEN 'ad' || (1 + floor(r.ad * 3000)::int) END,
            CASE WHEN r.state = 'attributed' THEN 'c' || (1 + floor(r.campaign * 200)::int) END,
            CASE WHEN r.state = 'attributed' THEN r.contact * 10 + r.click END,
            now(), 1, now()
     FROM (
       SELECT g,
              random() AS jitter,
              random() AS inbox,
              random() AS channel,
              random() AS network,
              random() AS ad,
              random() AS campaign,
              (1 + floor(random() * $7))::bigint AS contact,
              floor(random() * $8)::int AS click,
              CASE WHEN random() < $9 THEN 'attributed'
                   WHEN random() < 0.1 THEN 'retracted'
                   ELSE 'organic' END AS state
       FROM generate_series($5::int, $6::int) g
       OFFSET 0
     ) r`,
    [
      workspaceId,
      type,
      `${type}-`,
      LAST_TOUCH_7D_VERSION,
      offset,
      offset + rows - 1,
      contactsOf(type),
      type === "conversationStarted" ? 2 : 3,
      adShare,
      typeRows,
    ],
  )
}

/** Fails unless the seeded data has the intended cardinality, so timings are not on a degenerate shape. */
const assertSeededShape = async (): Promise<void> => {
  for (const [type, rows] of [
    ["conversationStarted", conversationRows],
    ["phoneCaptured", phoneRows],
  ] as const) {
    const contacts = contactsOf(type)
    const { rows: found } = await client.query<{
      contacts: string
      states: string
      clicks: string
    }>(
      `SELECT count(DISTINCT "contactId") AS contacts,
              count(DISTINCT "state") AS states,
              count(DISTINCT ("contactId", "referralEventId")) AS clicks
       FROM "AdvertisingAttributionFact"
       WHERE "workspaceId" = $1::bigint AND "outcomeType" = $2::"adsOutcomeType"`,
      [workspaceId, type],
    )
    const distinct = Number(found[0]?.contacts)
    const expected = contacts * (1 - Math.exp(-rows / contacts))
    const states = Number(found[0]?.states)
    const clicks = Number(found[0]?.clicks)
    console.log(
      `${type}: ${rows} facts, ${distinct} contacts (expected about ${Math.round(expected)}), ${states} states, ${clicks} distinct (contact, click)`,
    )
    if (Math.abs(distinct - expected) > expected * 0.05) {
      throw new Error(`${type}: distinct contacts are not near ${expected}`)
    }
    const expectedStates = type === "conversationStarted" ? 3 : 2
    if (states < expectedStates) {
      throw new Error(`${type}: expected at least ${expectedStates} states`)
    }
    if (type === "phoneCaptured" && clicks <= distinct) {
      throw new Error("phoneCaptured: contacts have a single click each")
    }
  }
}

const seed = async (): Promise<void> => {
  const started = performance.now()
  for (const [type, rows] of [
    ["conversationStarted", conversationRows],
    ["phoneCaptured", phoneRows],
  ] as const) {
    for (let done = 0; done < rows; done += CHUNK) {
      await insertChunk(type, done, Math.min(CHUNK, rows - done), rows)
    }
  }
  await client.query('ANALYZE "AdvertisingAttributionFact"')
  await assertSeededShape()
  console.log(
    `seeded ${total} facts in ${((performance.now() - started) / 1000).toFixed(0)} s`,
  )
}

const scopeOf = (overrides: Partial<TimeReportScope> = {}): TimeReportScope => {
  const to = new Date(Math.floor(Date.now() / DAY_MS) * DAY_MS)
  const from = new Date(to.getTime() - 366 * DAY_MS)
  return {
    workspaceId,
    starts: Array.from(
      { length: 366 },
      (_, index) => new Date(from.getTime() + index * DAY_MS),
    ),
    to,
    withTotals: true,
    ...overrides,
  }
}

type Case = { name: string; query: ReturnType<typeof conversationCountQuery> }

const cases = (): Case[] => {
  const filtered = {
    network: "meta" as const,
    channel: "whatsapp",
    inboxIds: ["1", "2", "3", "4", "5"],
  }
  const phone = (mode: AdsPhoneCountMode, overrides = {}): Case["query"] =>
    phoneCountQuery(scopeOf(overrides), mode)
  return [
    {
      name: "conversations, day buckets",
      query: conversationCountQuery(scopeOf()),
    },
    {
      name: "conversations, day buckets, network+channel+inboxes",
      query: conversationCountQuery(scopeOf(filtered)),
    },
    {
      name: "conversations, 12 month buckets",
      query: conversationCountQuery(
        scopeOf({
          starts: scopeOf().starts.filter((_, index) => index % 30 === 0),
        }),
      ),
    },
    { name: "phones perAdClick", query: phone("perAdClick") },
    { name: "phones perContact", query: phone("perContact") },
    { name: "phones perMessage", query: phone("perMessage") },
    {
      name: "phones perAdClick, filtered",
      query: phone("perAdClick", filtered),
    },
    {
      name: "phones perContact, filtered",
      query: phone("perContact", filtered),
    },
  ]
}

const timeIt = async (query: Case["query"]): Promise<number[]> => {
  const timings: number[] = []
  for (let run = 0; run < RUNS; run++) {
    const started = performance.now()
    await db.execute(query)
    timings.push(performance.now() - started)
  }
  return timings.sort((a, b) => a - b)
}

const explain = async (query: Case["query"]): Promise<string> => {
  const { rows } = await db.execute<Record<string, string>>(
    sql`EXPLAIN (ANALYZE, BUFFERS) ${query}`,
  )
  return rows.map((row) => row["QUERY PLAN"]).join("\n")
}

const main = async (): Promise<void> => {
  await client.connect()
  try {
    const settings = await client.query(
      "SELECT current_setting('work_mem') AS work_mem, current_setting('shared_buffers') AS shared_buffers",
    )
    console.log("settings", settings.rows[0])
    await seed()
    for (const { name, query } of cases()) {
      const timings = await timeIt(query)
      const median = timings[Math.floor(RUNS / 2)] ?? 0
      const worst = timings.at(-1) ?? 0
      console.log(
        `\n=== ${name}: min ${timings[0]?.toFixed(0)} ms, median ${median.toFixed(0)} ms, max ${worst.toFixed(0)} ms (of ${RUNS})`,
      )
      console.log(await explain(query))
    }
    console.log(
      `\nnode rss ${(process.memoryUsage().rss / 1024 / 1024).toFixed(0)} MB`,
    )
  } finally {
    if (!keep) {
      await client.query(
        'DELETE FROM "AdvertisingAttributionFact" WHERE "workspaceId" = $1::bigint',
        [workspaceId],
      )
      console.log("removed the seeded facts")
    }
    await client.end()
  }
}

try {
  await main()
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
process.exit()
