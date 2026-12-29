// @vitest-environment node

/**
 * Real-Postgres coverage for the default values of a Messenger template:
 * `syncFromMeta` (full and partial) must leave the content sets alone unless
 * the template's fields changed (then it prunes the removed keys), and
 * `upsertContentSet` with `targets` / `deleteContentSet` with `targets` must reach
 * only the workspace's own compatible copies, all or nothing.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run with
 * `pnpm --filter @chatbotx.io/business test:db:parallel messenger-template-content-sets-db`
 * against a scratch database only.
 */

import { db } from "@chatbotx.io/database/client"
import {
  inboxModel,
  integrationMessengerModel,
  messengerMessageTemplateModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { messengerTemplateSignature } from "@chatbotx.io/flow-config"
import { createId } from "@chatbotx.io/utils"
import { eq } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { messengerMessageTemplateService } from "../../src/messenger-message-template/service"
import { realDatabaseUrl } from "../helpers/conversion-seed"

const components = [{ type: "BODY", text: "Hi {{1}}" }]

const metaTemplate = (sourceId: string, status: string) => ({
  id: sourceId,
  name: "promo",
  language: "vi",
  category: "UTILITY",
  status,
  components,
})

const seedPage = async (props: {
  workspaceId: string
  inboxStatus?: "connected" | "disconnected"
}): Promise<string> => {
  const [inbox] = await db
    .insert(inboxModel)
    .values({
      channel: "messenger",
      name: `page-${createId()}`,
      sourceId: createId(),
      status: props.inboxStatus ?? "connected",
      workspaceId: props.workspaceId,
    })
    .returning({ id: inboxModel.id })
  const [page] = await db
    .insert(integrationMessengerModel)
    .values({
      auth: {},
      conversationStarters: [],
      inboxId: inbox.id,
      name: "page",
      pageId: `page-${createId()}`,
      persistentMenus: [],
      personas: [],
      workspaceId: props.workspaceId,
    })
    .returning({ id: integrationMessengerModel.id })
  return page.id
}

const seedWorkspace = async (): Promise<{
  ownerId: string
  workspaceId: string
}> => {
  const ownerId = createId()
  const workspaceId = createId()
  await db.insert(userModel).values({
    id: ownerId,
    email: `template-defaults-${ownerId}@example.test`,
    name: "Template defaults test owner",
  })
  await db
    .insert(workspaceModel)
    .values({ id: workspaceId, ownerId, name: "Template defaults test" })
  return { ownerId, workspaceId }
}

const readSets = async (integrationMessengerId: string) => {
  const [row] = await db
    .select({ contentSets: messengerMessageTemplateModel.contentSets })
    .from(messengerMessageTemplateModel)
    .where(
      eq(
        messengerMessageTemplateModel.integrationMessengerId,
        integrationMessengerId,
      ),
    )
  return row?.contentSets
}

const idOf = async (pageId: string): Promise<string> =>
  (
    await db
      .select({ id: messengerMessageTemplateModel.id })
      .from(messengerMessageTemplateModel)
      .where(eq(messengerMessageTemplateModel.integrationMessengerId, pageId))
  )[0].id

type CopyOverrides = {
  name?: string
  language?: string
  status?: string
  components?: unknown
  contentSets:
    | { name: string; isDefault: boolean; params: Record<string, string> }[]
    | null
  /** Leave the signature NULL, as a row not yet backfilled has it. */
  unbackfilled?: boolean
}

/** Inserts a template copy straight into the table, with the signature set or left NULL. */
const insertCopy = async (pageId: string, copy: CopyOverrides) => {
  const copyComponents = copy.components ?? components
  await db.insert(messengerMessageTemplateModel).values({
    name: copy.name ?? "promo",
    integrationMessengerId: pageId,
    sourceId: `meta-${createId()}`,
    language: copy.language ?? "vi",
    category: "UTILITY",
    status: copy.status ?? "APPROVED",
    parameterFormat: "POSITIONAL",
    components: copyComponents,
    parameterSignature: copy.unbackfilled
      ? null
      : messengerTemplateSignature({
          parameterFormat: "POSITIONAL",
          components: copyComponents,
        }),
    contentSets: copy.contentSets,
  })
}

const set = (name: string, params: Record<string, string>) => ({
  name,
  isDefault: true,
  params,
})

const overviewOf = async (
  seed: { workspaceId: string },
  pageId: string,
  search?: string,
) =>
  await messengerMessageTemplateService.listContentSetsOverview({
    workspaceId: seed.workspaceId,
    integrationMessengerId: pageId,
    search,
  })

const cleanup = async (seed: { ownerId: string; workspaceId: string }) => {
  await db.delete(workspaceModel).where(eq(workspaceModel.id, seed.workspaceId))
  await db.delete(userModel).where(eq(userModel.id, seed.ownerId))
}

describe.skipIf(!realDatabaseUrl())(
  "Messenger template content sets against Postgres",
  () => {
    test("a full and a partial sync keep the sets while Meta data updates", async () => {
      const seed = await seedWorkspace()
      try {
        const pageId = await seedPage(seed)
        const sync = (status: string, isPartialSync: boolean) =>
          messengerMessageTemplateService.syncFromMeta({
            integrationMessengerId: pageId,
            templates: [metaTemplate("meta-1", status)],
            isPartialSync,
          })
        await sync("PENDING", false)
        await messengerMessageTemplateService.upsertContentSet({
          workspaceId: seed.workspaceId,
          id: await idOf(pageId),
          name: "Tết",
          params: { "body.1": "Ann" },
        })

        await sync("APPROVED", false)
        await sync("APPROVED", true)

        expect(await readSets(pageId)).toEqual([
          { name: "Tết", isDefault: true, params: { "body.1": "Ann" } },
        ])
      } finally {
        await cleanup(seed)
      }
    })

    test("sync writes the parameter signature, and the overview groups by it in SQL", async () => {
      const mine = await seedWorkspace()
      try {
        const pageA = await seedPage(mine)
        const pageB = await seedPage(mine)
        const pageC = await seedPage(mine)
        const twoFields = [{ type: "BODY", text: "Hi {{1}} {{2}}" }]
        for (const [pageId, comps] of [
          [pageA, components],
          [pageB, components],
          [pageC, twoFields],
        ] as const) {
          await messengerMessageTemplateService.syncFromMeta({
            integrationMessengerId: pageId,
            isPartialSync: false,
            templates: [
              {
                ...metaTemplate(`meta-${pageId}`, "APPROVED"),
                components: comps,
              },
            ],
          })
        }
        await messengerMessageTemplateService.upsertContentSet({
          workspaceId: mine.workspaceId,
          id: await idOf(pageA),
          name: "Tết",
          params: { "body.1": "Ann" },
        })

        const overview =
          await messengerMessageTemplateService.listContentSetsOverview({
            workspaceId: mine.workspaceId,
            integrationMessengerId: pageA,
          })

        expect(overview.rows).toHaveLength(1)
        expect(overview.rows[0]).toMatchObject({
          pageCount: 2,
          filledCount: 1,
          coverage: "partial",
          hasOtherVersions: true,
        })
        expect(overview.counts).toEqual({
          all: 1,
          none: 0,
          partial: 1,
          full: 0,
        })
        const [{ parameterSignature }] = await db
          .select({
            parameterSignature:
              messengerMessageTemplateModel.parameterSignature,
          })
          .from(messengerMessageTemplateModel)
          .where(
            eq(messengerMessageTemplateModel.integrationMessengerId, pageA),
          )
        expect(parameterSignature).toBe(
          JSON.stringify([
            "POSITIONAL",
            [["body.1", "body", "text", true, "{{1}}"]],
          ]),
        )
      } finally {
        await cleanup(mine)
      }
    })

    test("a sync that removes a field prunes it from every set and drops a set left empty", async () => {
      const seed = await seedWorkspace()
      try {
        const pageId = await seedPage(seed)
        const sync = (components: unknown) =>
          messengerMessageTemplateService.syncFromMeta({
            integrationMessengerId: pageId,
            isPartialSync: false,
            templates: [{ ...metaTemplate("meta-1", "APPROVED"), components }],
          })
        await sync([{ type: "BODY", text: "Hi {{1}} {{2}}" }])
        const id = await idOf(pageId)
        const upsert = (name: string, params: Record<string, string>) =>
          messengerMessageTemplateService.upsertContentSet({
            workspaceId: seed.workspaceId,
            id,
            name,
            params,
          })
        await upsert("Tết", { "body.1": "Ann", "body.2": "Bo" })
        await upsert("Second", { "body.2": "only" })

        await sync(components)

        expect(await readSets(pageId)).toEqual([
          { name: "Tết", isDefault: true, params: { "body.1": "Ann" } },
        ])

        await sync([{ type: "BODY", text: "No fields" }])
        expect(await readSets(pageId)).toBeNull()
      } finally {
        await cleanup(seed)
      }
    })

    test("targets reach this workspace's compatible copies only, all or nothing", async () => {
      const mine = await seedWorkspace()
      const other = await seedWorkspace()
      try {
        const pageA = await seedPage(mine)
        const pageB = await seedPage(mine)
        const foreignPage = await seedPage(other)
        for (const pageId of [pageA, pageB, foreignPage]) {
          await messengerMessageTemplateService.syncFromMeta({
            integrationMessengerId: pageId,
            templates: [metaTemplate(`meta-${pageId}`, "APPROVED")],
            isPartialSync: false,
          })
        }
        const [a, b, foreign] = [
          await idOf(pageA),
          await idOf(pageB),
          await idOf(foreignPage),
        ]
        const request = (templateIds: string[]) =>
          messengerMessageTemplateService.upsertContentSet({
            workspaceId: mine.workspaceId,
            id: a,
            name: "Tết",
            params: { "body.1": "Ann" },
            targets: templateIds.map((templateId) => ({ templateId })),
          })

        await expect(request([a, b, foreign])).rejects.toMatchObject({
          code: "validation",
        })
        expect(await readSets(pageA)).toBeNull()
        expect(await readSets(pageB)).toBeNull()

        await expect(request([a, b])).resolves.toEqual({
          updated: 2,
          unchanged: 0,
        })
        expect(await readSets(pageA)).toEqual(await readSets(pageB))
        expect(await readSets(foreignPage)).toBeNull()

        await expect(
          messengerMessageTemplateService.deleteContentSet({
            workspaceId: mine.workspaceId,
            id: a,
            name: "tết",
            targets: [{ templateId: b }],
          }),
        ).resolves.toEqual({ updated: 1, unchanged: 0 })
        expect(await readSets(pageB)).toBeNull()
        expect(await readSets(pageA)).not.toBeNull()
      } finally {
        await cleanup(mine)
        await cleanup(other)
      }
    })

    test("overview: one set name across Pages in any case and key order is not mixed", async () => {
      const mine = await seedWorkspace()
      try {
        const pageA = await seedPage(mine)
        const pageB = await seedPage(mine)
        await insertCopy(pageA, {
          contentSets: [set("Tết", { "body.1": "A", "body.2": "B" })],
        })
        await insertCopy(pageB, {
          contentSets: [set("TẾT", { "body.2": "B", "body.1": "A" })],
        })

        const { rows } = await overviewOf(mine, pageA)

        expect(rows[0]).toMatchObject({
          setNames: ["Tết"],
          hasMixedValues: false,
        })
      } finally {
        await cleanup(mine)
      }
    })

    test("overview: different params under one set name are mixed", async () => {
      const mine = await seedWorkspace()
      try {
        const pageA = await seedPage(mine)
        const pageB = await seedPage(mine)
        await insertCopy(pageA, {
          contentSets: [set("Tết", { "body.1": "A" })],
        })
        await insertCopy(pageB, {
          contentSets: [set("tết", { "body.1": "B" })],
        })

        const { rows } = await overviewOf(mine, pageA)

        expect(rows[0]).toMatchObject({
          setNames: ["Tết"],
          hasMixedValues: true,
        })
      } finally {
        await cleanup(mine)
      }
    })

    test("overview: copies whose signature is NULL count only as themselves and are not fillable", async () => {
      const mine = await seedWorkspace()
      try {
        const pageA = await seedPage(mine)
        const pageB = await seedPage(mine)
        await insertCopy(pageA, {
          contentSets: [set("Tết", { "body.1": "A" })],
          unbackfilled: true,
        })
        await insertCopy(pageB, {
          contentSets: [set("Tết", { "body.1": "B" })],
          unbackfilled: true,
        })

        const { rows, counts } = await overviewOf(mine, pageA)

        expect(rows[0]).toMatchObject({
          pageCount: 1,
          filledCount: 1,
          hasMixedValues: false,
        })
        expect(counts).toMatchObject({ all: 1, none: 0, partial: 0, full: 0 })
      } finally {
        await cleanup(mine)
      }
    })

    test("a sync that removes the default's last field promotes the first remaining set", async () => {
      const seed = await seedWorkspace()
      try {
        const pageId = await seedPage(seed)
        const sync = (templateComponents: unknown) =>
          messengerMessageTemplateService.syncFromMeta({
            integrationMessengerId: pageId,
            isPartialSync: false,
            templates: [
              {
                ...metaTemplate("meta-1", "APPROVED"),
                components: templateComponents,
              },
            ],
          })
        await sync([{ type: "BODY", text: "Hi {{1}} {{2}}" }])
        const id = await idOf(pageId)
        const upsert = (name: string, params: Record<string, string>) =>
          messengerMessageTemplateService.upsertContentSet({
            workspaceId: seed.workspaceId,
            id,
            name,
            params,
          })
        await upsert("Gone", { "body.2": "only" })
        await upsert("A", { "body.1": "a" })
        await upsert("B", { "body.1": "b" })

        await sync(components)

        expect(await readSets(pageId)).toEqual([
          { name: "A", isDefault: true, params: { "body.1": "a" } },
          { name: "B", isDefault: false, params: { "body.1": "b" } },
        ])
      } finally {
        await cleanup(seed)
      }
    })

    test("copyContentSets writes every set in one call, in order, with a single default", async () => {
      const seed = await seedWorkspace()
      try {
        const pageId = await seedPage(seed)
        await insertCopy(pageId, { contentSets: null })

        await messengerMessageTemplateService.copyContentSets({
          workspaceId: seed.workspaceId,
          id: await idOf(pageId),
          sets: [
            { name: "A", isDefault: false, params: { "body.1": "a" } },
            { name: "B", isDefault: false, params: { "body.1": "b" } },
            { name: "C", isDefault: true, params: { "body.1": "c" } },
          ],
        })

        expect(await readSets(pageId)).toEqual([
          { name: "A", isDefault: false, params: { "body.1": "a" } },
          { name: "B", isDefault: false, params: { "body.1": "b" } },
          { name: "C", isDefault: true, params: { "body.1": "c" } },
        ])
      } finally {
        await cleanup(seed)
      }
    })

    test("a first set saved with isDefault false is stored as the default", async () => {
      const seed = await seedWorkspace()
      try {
        const pageId = await seedPage(seed)
        await insertCopy(pageId, { contentSets: null })

        await messengerMessageTemplateService.upsertContentSet({
          workspaceId: seed.workspaceId,
          id: await idOf(pageId),
          name: "Tết",
          params: { "body.1": "Ann" },
          isDefault: false,
        })

        expect(await readSets(pageId)).toEqual([
          { name: "Tết", isDefault: true, params: { "body.1": "Ann" } },
        ])
      } finally {
        await cleanup(seed)
      }
    })

    test("overview: a copy without sets next to one with sets lists only the stored sets", async () => {
      const mine = await seedWorkspace()
      try {
        const pageA = await seedPage(mine)
        const pageB = await seedPage(mine)
        await insertCopy(pageA, { contentSets: null })
        await insertCopy(pageB, {
          contentSets: [set("Tết", { "body.1": "B" })],
        })

        const { rows } = await overviewOf(mine, pageA)

        expect(rows[0]).toMatchObject({
          setNames: ["Tết"],
          pageCount: 2,
          filledCount: 1,
        })
      } finally {
        await cleanup(mine)
      }
    })

    test('overview: the search finds a lowercase "body" component', async () => {
      const mine = await seedWorkspace()
      try {
        const pageA = await seedPage(mine)
        await insertCopy(pageA, {
          name: "lower",
          components: [{ type: "body", text: "Hello {{1}} friend" }],
          contentSets: null,
        })

        const { rows } = await overviewOf(mine, pageA, "friend")

        expect(rows.map((row) => row.name)).toEqual(["lower"])
      } finally {
        await cleanup(mine)
      }
    })

    test("listContentSetCandidates: one read returns the approved copies of the rows on connected Pages of the workspace only", async () => {
      const mine = await seedWorkspace()
      const other = await seedWorkspace()
      try {
        const tet = [set("Tết", { "body.1": "Ann" })]
        const connected = await seedPage(mine)
        const disconnected = await seedPage({
          ...mine,
          inboxStatus: "disconnected",
        })
        const pending = await seedPage(mine)
        const otherLanguage = await seedPage(mine)
        const otherName = await seedPage(mine)
        const foreign = await seedPage(other)
        await insertCopy(connected, { contentSets: tet })
        await insertCopy(disconnected, { contentSets: tet })
        await insertCopy(pending, { status: "PENDING", contentSets: tet })
        await insertCopy(otherLanguage, {
          language: "en_US",
          contentSets: tet,
        })
        await insertCopy(otherName, { name: "other", contentSets: tet })
        await insertCopy(foreign, { contentSets: tet })

        const candidates =
          await messengerMessageTemplateService.listContentSetCandidates({
            workspaceId: mine.workspaceId,
            rows: [
              { templateName: "promo", language: "vi", setName: "Tết" },
              { templateName: "promo", language: "en_US", setName: "Tết" },
            ],
          })

        expect(
          candidates.map(({ name, language }) => [name, language]).sort(),
        ).toEqual([
          ["promo", "en_US"],
          ["promo", "vi"],
        ])
        const viCandidate = candidates.find(({ language }) => language === "vi")
        // The PENDING copy and the disconnected Page are left out by the query;
        // only what the expansion reads comes back.
        expect(viCandidate).toMatchObject({ name: "promo", contentSets: tet })
        expect(viCandidate?.inboxId).toBeTruthy()
      } finally {
        await cleanup(mine)
        await cleanup(other)
      }
    })
  },
)
