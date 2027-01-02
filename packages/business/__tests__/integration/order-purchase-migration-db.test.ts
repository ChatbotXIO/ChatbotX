// @vitest-environment node

/**
 * The data step of the migration `20261230074059_inbox_purchase_rules`, which
 * gives the Inbox order Purchase to Auto send rules: who gets a rule, what the
 * rule is, its id, and that a second run adds nothing.
 *
 * The statement reaches every workspace of a database, so the suite works in one
 * of its own, built by the real migration runner. Opt-in like the other
 * `__tests__/integration` suites: skipped unless `DATABASE_URL` points at a
 * reachable server whose role may create databases, and never on the dev
 * database.
 */

import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"
import type { DatabaseClient } from "@chatbotx.io/database/client"
import { ECOMMERCE_SETTINGS_DEFAULTS } from "@chatbotx.io/database/partials"
import {
  adsConversionRuleModel,
  ecommerceSettingsModel,
  integrationInstagramModel,
  integrationWhatsappModel,
  orderModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createdAtFromId, createSnowflakeGenerator } from "@chatbotx.io/utils"
import { afterAll, describe, expect, test } from "vitest"
import type { AdsEligibleChannel } from "../../src/ads-conversion/channel-fields"
import {
  realDatabaseUrl,
  seedInbox,
  seedMessengerIntegration,
  seedOwner,
  seedWorkspace,
} from "../helpers/conversion-seed"
import { createThrowawayDatabase } from "../helpers/throwaway-database"

const MIGRATION = "20261230074059_inbox_purchase_rules"
const DEV_DATABASE = "chatbotx"

const serverUrl = realDatabaseUrl()
const throwaway =
  serverUrl && new URL(serverUrl).pathname !== `/${DEV_DATABASE}`
    ? await createThrowawayDatabase(serverUrl, "inbox_purchase_rules")
    : null
if (throwaway) {
  process.env.DATABASE_URL = throwaway.url
}

const databasePackage = join(import.meta.dirname, "../../../database")
const dataStep = readFileSync(
  join(databasePackage, "drizzle", MIGRATION, "migration.sql"),
  "utf8",
).split("--> statement-breakpoint")

let sequence = 0
const unique = () => `${Date.now()}-${++sequence}`

type Channel = "messenger" | "instagram" | "whatsapp"

const seedsOf = (client: DatabaseClient) => {
  const inboxOf = (workspaceId: string, channel: Channel) =>
    seedInbox(client, {
      name: "migration",
      channel,
      sourceId: `migration-${unique()}`,
      workspaceId,
    })

  return {
    async shop(orderSource: "manual" | "webshop" = "manual") {
      const ownerId = await seedOwner(
        client,
        `migration-${unique()}@example.test`,
      )
      const workspaceId = await seedWorkspace(client, {
        name: `migration-${unique()}`,
        ownerId,
      })
      await client.insert(orderModel).values({
        workspaceId,
        number: 1,
        source: orderSource,
        currency: "USD",
        subtotal: 10,
        discountTotal: 0,
        shippingTotal: 0,
        serviceFeeTotal: 0,
        taxTotal: 0,
        total: 10,
      })
      return { workspaceId, ownerId }
    },

    async messenger(
      workspaceId: string,
      over: Partial<Parameters<typeof seedMessengerIntegration>[1]> = {},
    ) {
      return seedMessengerIntegration(client, {
        pageId: `page-${unique()}`,
        name: "migration",
        workspaceId,
        inboxId: await inboxOf(workspaceId, "messenger"),
        datasetId: "ds-m",
        hasCapiScope: true,
        ...over,
      })
    },

    async instagram(workspaceId: string, type: "instagram" | "facebook") {
      const [row] = await client
        .insert(integrationInstagramModel)
        .values({
          auth: {},
          igId: `ig-${unique()}`,
          pageId: `page-${unique()}`,
          name: "migration",
          username: "migration",
          conversationStarters: [],
          persistentMenus: [],
          type,
          datasetId: "ds-i",
          hasCapiScope: true,
          workspaceId,
          inboxId: await inboxOf(workspaceId, "instagram"),
        })
        .returning({ id: integrationInstagramModel.id })
      return row?.id ?? ""
    },

    // No stored scope: WhatsApp needs none.
    async whatsapp(workspaceId: string) {
      const [row] = await client
        .insert(integrationWhatsappModel)
        .values({
          auth: {},
          phoneNumberId: `pn-${unique()}`,
          wabaId: "waba",
          businessId: "biz",
          name: "migration",
          datasetId: "ds-w",
          workspaceId,
          inboxId: await inboxOf(workspaceId, "whatsapp"),
        })
        .returning({ id: integrationWhatsappModel.id })
      return row?.id ?? ""
    },

    async rule(
      workspaceId: string,
      over: Partial<typeof adsConversionRuleModel.$inferInsert>,
    ) {
      const [row] = await client
        .insert(adsConversionRuleModel)
        .values({
          workspaceId,
          channel: "messenger",
          eventType: "purchase",
          trigger: { type: "orderStatus", statuses: ["orderAccepted"] },
          valueSource: "orderTotal",
          audience: "everyone",
          ...over,
        })
        .returning({ id: adsConversionRuleModel.id })
      return row?.id ?? ""
    },
  }
}

const placeIdOf = (id: string) => (BigInt(id) / 1024n) % 16n

describe.skipIf(!throwaway)("Inbox Purchase rules migration", async () => {
  // After the environment points at the throwaway database: these connect on
  // import, so none of them may be imported statically.
  const { db, eq, sql } = await import("@chatbotx.io/database/client")
  const { metaCapiDestinationRepository } = await import(
    "@chatbotx.io/database/repositories"
  )
  const { perChannelIntegrationIdsOrNull } = await import(
    "../../src/ads-conversion/channel-fields"
  )
  const { supportedAudiencesByChannel } = await import(
    "../../src/ads-conversion/rule-audience"
  )
  const { toInsertValues } = await import(
    "../../src/ads-conversion/rule-values"
  )
  const { createAdsConversionRuleInput } = await import(
    "../../src/ads-conversion/schema"
  )
  const { resolveCapiConnection } = await import(
    "../../src/meta-conversions/connection-state"
  )

  afterAll(async () => {
    await db.$client.end()
    await throwaway?.drop()
  })

  const assertOwnDatabase = async () => {
    const { rows } = await db.execute<{ name: string }>(
      sql`SELECT current_database() AS name`,
    )
    expect(rows[0]?.name).not.toBe(DEV_DATABASE)
    expect(rows[0]?.name).toBe(new URL(throwaway?.url ?? "").pathname.slice(1))
  }

  const rulesOf = (workspaceId: string) =>
    db
      .select()
      .from(adsConversionRuleModel)
      .where(eq(adsConversionRuleModel.workspaceId, workspaceId))

  const runDataStep = async () => {
    await db.transaction(async (tx) => {
      for (const statement of dataStep) {
        await tx.execute(sql.raw(statement))
      }
    })
  }

  /** What saving the migrated rule through the app would store. */
  const appRuleValues = (
    workspaceId: string,
    channel: AdsEligibleChannel,
    integrationId: string,
  ) =>
    toInsertValues(
      createAdsConversionRuleInput.parse({
        workspaceId,
        channel,
        ...perChannelIntegrationIdsOrNull(channel, integrationId),
        eventType: "purchase",
        trigger: {
          type: "orderStatus",
          statuses: ["orderAccepted"],
          sources: ["manual"],
        },
        valueSource: "orderTotal",
        audience: supportedAudiencesByChannel[channel].has("everyone")
          ? "everyone"
          : "adAttributed",
      }),
    )

  test("creates the rule on each connected destination of a target, once", async () => {
    await assertOwnDatabase()
    const seed = seedsOf(db)

    const shop = await seed.shop()
    const messengerId = await seed.messenger(shop.workspaceId)
    const instagramId = await seed.instagram(shop.workspaceId, "facebook")
    await seed.instagram(shop.workspaceId, "instagram")
    const whatsappId = await seed.whatsapp(shop.workspaceId)
    // Not connected: no dataset, disconnected, no token nor scope.
    await seed.messenger(shop.workspaceId, { datasetId: null })
    await seed.messenger(shop.workspaceId, {
      capiDisconnectedAt: new Date(),
    })
    await seed.messenger(shop.workspaceId, { hasCapiScope: false })

    const metaOff = await seed.shop()
    await seed.messenger(metaOff.workspaceId)
    await db.insert(ecommerceSettingsModel).values({
      workspaceId: metaOff.workspaceId,
      ...ECOMMERCE_SETTINGS_DEFAULTS.general,
      ...ECOMMERCE_SETTINGS_DEFAULTS.payments,
      ...ECOMMERCE_SETTINGS_DEFAULTS.shipping,
      ...ECOMMERCE_SETTINGS_DEFAULTS.checkout,
      adSignals: { meta: false },
    })
    const noInboxOrder = await seed.shop("webshop")
    await seed.messenger(noInboxOrder.workspaceId)
    const purging = await seed.shop()
    await seed.messenger(purging.workspaceId)
    await db
      .update(workspaceModel)
      .set({ purgeStartedAt: new Date() })
      .where(eq(workspaceModel.id, purging.workspaceId))

    const withRules = await seed.shop()
    // Enabled equivalents: also for more sources, or for every source.
    for (const sources of [["manual", "webshop"] as const, undefined]) {
      await seed.rule(withRules.workspaceId, {
        integrationMessengerId: await seed.messenger(withRules.workspaceId),
        trigger: {
          type: "orderStatus",
          statuses: ["orderAccepted"],
          ...(sources && { sources: [...sources] }),
        },
      })
    }
    // Rules that do not send the same thing.
    const uncoveredId = await seed.messenger(withRules.workspaceId)
    for (const over of [
      { enabled: false },
      { audience: "adAttributed" as const },
      {
        trigger: {
          type: "orderStatus" as const,
          statuses: ["orderPaid" as const],
        },
      },
      {
        trigger: {
          type: "orderStatus" as const,
          statuses: ["orderAccepted" as const],
          sources: ["shopify" as const],
        },
      },
    ]) {
      await seed.rule(withRules.workspaceId, {
        integrationMessengerId: uncoveredId,
        ...over,
      })
    }
    const userRules = await rulesOf(withRules.workspaceId)
    // An app process holds an id before the migration and inserts after it.
    const heldId = createSnowflakeGenerator({ placeId: 1 }).generate()

    await runDataStep()

    const rules = await rulesOf(shop.workspaceId)
    const destinations = [
      ["messenger", messengerId],
      ["instagram", instagramId],
      ["whatsapp", whatsappId],
    ] as const
    expect(rules).toHaveLength(destinations.length)
    for (const [channel, integrationId] of destinations) {
      const expected = appRuleValues(shop.workspaceId, channel, integrationId)
      expect(rules.find((rule) => rule.channel === channel)).toMatchObject({
        ...expected,
        enabled: true,
        updatedVia: null,
        createdById: null,
      })
    }

    // The SQL and the app agree on which destinations are connected.
    const connected = (
      await metaCapiDestinationRepository.listByWorkspace(shop.workspaceId)
    )
      .filter((row) => resolveCapiConnection(row.channel, row) === "connected")
      .map((row) => `${row.channel}:${row.integrationId}`)
    expect(connected.sort()).toEqual(
      destinations.map(([channel, id]) => `${channel}:${id}`).sort(),
    )

    for (const rule of rules) {
      expect(placeIdOf(rule.id)).toBe(0n)
      expect(
        Math.abs(
          (createdAtFromId(rule.id)?.getTime() ?? 0) - rule.createdAt.getTime(),
        ),
      ).toBeLessThan(1000)
    }
    await expect(
      seed.rule(shop.workspaceId, {
        id: heldId,
        integrationMessengerId: messengerId,
        enabled: false,
      }),
    ).resolves.toBe(heldId)

    for (const skipped of [metaOff, noInboxOrder, purging]) {
      expect(await rulesOf(skipped.workspaceId)).toEqual([])
    }
    const afterRules = await rulesOf(withRules.workspaceId)
    expect(afterRules).toEqual(expect.arrayContaining(userRules))
    expect(
      afterRules.filter(
        (rule) => !userRules.some((before) => before.id === rule.id),
      ),
    ).toEqual([
      expect.objectContaining({ integrationMessengerId: uncoveredId }),
    ])

    const snapshot = () =>
      db.execute(sql`SELECT count(*), max("id") FROM "AdsConversionRule"`)
    const before = (await snapshot()).rows
    await runDataStep()
    expect((await snapshot()).rows).toEqual(before)
  })

  test("runs through the real runner: a failure leaves nothing, a success is recorded", async () => {
    await assertOwnDatabase()
    const seed = seedsOf(db)
    const shop = await seed.shop()
    await seed.messenger(shop.workspaceId)

    const ledger = async () =>
      (
        await db.execute<{ name: string }>(
          sql`SELECT name FROM drizzle.__drizzle_migrations WHERE name = ${MIGRATION}`,
        )
      ).rows[0]
    expect(await ledger()).toBeDefined()
    const migrate = () =>
      promisify(execFile)(
        process.execPath,
        [join(databasePackage, "scripts/run-migrations.mjs")],
        { cwd: databasePackage, env: process.env },
      )

    try {
      await db.execute(sql`
        CREATE OR REPLACE FUNCTION refuse_migrated_rule() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'refused by test'; END $$ LANGUAGE plpgsql`)
      await db.execute(
        sql.raw(`
          CREATE TRIGGER refuse_migrated_rule BEFORE INSERT ON "AdsConversionRule"
          FOR EACH ROW WHEN (NEW."workspaceId" = ${BigInt(shop.workspaceId)})
          EXECUTE FUNCTION refuse_migrated_rule()`),
      )
      await db.execute(
        sql`DELETE FROM drizzle.__drizzle_migrations WHERE name = ${MIGRATION}`,
      )

      await expect(migrate()).rejects.toThrow("refused by test")
      expect(await ledger()).toBeUndefined()
      expect(await rulesOf(shop.workspaceId)).toEqual([])

      await db.execute(
        sql`DROP TRIGGER refuse_migrated_rule ON "AdsConversionRule"`,
      )
      await migrate()

      expect(await ledger()).toMatchObject({ name: MIGRATION })
      const [rule] = await rulesOf(shop.workspaceId)
      expect(placeIdOf(rule?.id ?? "1024")).toBe(0n)

      // The rollback in docs/conversions.md finds exactly these rules.
      await db.execute(
        sql.raw(
          readFileSync(
            join(databasePackage, "../../docs/conversions.md"),
            "utf8",
          )
            .split("<!-- inbox-purchase-rollback -->")[1]
            ?.split("```sql")[1]
            ?.split("```")[0] ?? "",
        ),
      )
      const [disabled] = await rulesOf(shop.workspaceId)
      expect(disabled?.enabled).toBe(false)
    } finally {
      await db.execute(
        sql`DROP TRIGGER IF EXISTS refuse_migrated_rule ON "AdsConversionRule"`,
      )
      await db.execute(sql`DROP FUNCTION IF EXISTS refuse_migrated_rule()`)
    }
  })
})
