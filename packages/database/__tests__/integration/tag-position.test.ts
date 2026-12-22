// @vitest-environment node

/**
 * Tag display order and position renumbering against a real database: tags
 * with a position first (whatever their color), then colored before uncolored
 * by name, in the conversation-row previews and the composer options alike;
 * and `renumberPositions` keeping the positioned tags 1..N.
 */

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { tagRepository } from "../../src/repositories/tag/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors the database client schema registration
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const RED = "#FF0000"

type Fixture = {
  contactId: string
  otherWorkspaceId: string
  userId: string
  workspaceId: string
}

type TagSeed = { name: string; color?: string; position?: number }

describe.skipIf(!databaseUrl)("tag position", () => {
  let client: Client
  let fixture: Fixture

  const database = () => drizzle({ client, relations, schema })
  const asClient = () => database() as unknown as DatabaseClient

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
  })

  afterAll(async () => {
    await client?.end()
  })

  beforeEach(async () => {
    const db = database()
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(schema.userModel)
      .values({ email: `tag-position-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    const [workspace, otherWorkspace] = await db
      .insert(schema.workspaceModel)
      .values([
        { name: `tag-position-${suffix}`, ownerId: user.id },
        { name: `tag-position-other-${suffix}`, ownerId: user.id },
      ])
      .returning({ id: schema.workspaceModel.id })
    const [contact] = await db
      .insert(schema.contactModel)
      .values({ workspaceId: workspace.id })
      .returning({ id: schema.contactModel.id })
    fixture = {
      contactId: contact.id,
      otherWorkspaceId: otherWorkspace.id,
      userId: user.id,
      workspaceId: workspace.id,
    }
  })

  afterEach(async () => {
    const db = database()
    for (const workspaceId of [fixture.workspaceId, fixture.otherWorkspaceId]) {
      await db
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, workspaceId))
    }
    await db
      .delete(schema.userModel)
      .where(eq(schema.userModel.id, fixture.userId))
  })

  const createTags = async (seeds: TagSeed[], workspaceId?: string) =>
    await database()
      .insert(schema.tagModel)
      .values(
        seeds.map((seed) => ({
          name: seed.name,
          color: seed.color ?? null,
          position: seed.position ?? null,
          workspaceId: workspaceId ?? fixture.workspaceId,
        })),
      )
      .returning({ id: schema.tagModel.id, name: schema.tagModel.name })

  const positionsByName = async (workspaceId = fixture.workspaceId) => {
    const rows = await database()
      .select({
        name: schema.tagModel.name,
        position: schema.tagModel.position,
      })
      .from(schema.tagModel)
      .where(eq(schema.tagModel.workspaceId, workspaceId))
    return Object.fromEntries(rows.map((row) => [row.name, row.position]))
  }

  const setPosition = async (id: string, position: number | null) => {
    await database()
      .update(schema.tagModel)
      .set({ position })
      .where(eq(schema.tagModel.id, id))
  }

  const renumber = async (moved?: { id: string; tie: "first" | "last" }) => {
    await database().transaction(async (tx) => {
      const txClient = tx as unknown as DatabaseClient
      await tagRepository.lockPositions(fixture.workspaceId, txClient)
      await tagRepository.renumberPositions(
        { workspaceId: fixture.workspaceId, moved },
        txClient,
      )
    })
  }

  describe("display order", () => {
    // Positioned tags lead whatever their color; the rest go colored first.
    const seeds: TagSeed[] = [
      { name: "alpha" },
      { name: "bravo", color: RED },
      { name: "charlie", position: 2, color: RED },
      { name: "delta", position: 1 },
      { name: "echo", color: RED },
    ]
    const expected = ["delta", "charlie", "bravo", "echo", "alpha"]

    test("orders a conversation row's tags", async () => {
      const tags = await createTags(seeds)
      await database()
        .insert(schema.contactsToTagsModel)
        .values(
          tags.map((tag) => ({ contactId: fixture.contactId, tagId: tag.id })),
        )

      const previews = await tagRepository.listTagPreviewsByContactIds(
        {
          contactIds: [fixture.contactId],
          limit: 3,
          workspaceId: fixture.workspaceId,
        },
        asClient(),
      )

      const preview = previews.get(fixture.contactId)
      expect(preview?.tagCount).toBe(5)
      expect(preview?.tagPreview.map((tag) => tag.name)).toEqual(
        expected.slice(0, 3),
      )
    })

    test("orders the tag options, and the colored-only list", async () => {
      await createTags(seeds)

      const all = await tagRepository.listOptions(
        { workspaceId: fixture.workspaceId, page: 1, perPage: 50 },
        asClient(),
      )
      const colored = await tagRepository.listOptions(
        {
          workspaceId: fixture.workspaceId,
          page: 1,
          perPage: 50,
          coloredOnly: true,
        },
        asClient(),
      )

      expect(all.data.map((tag) => tag.name)).toEqual(expected)
      expect(colored.data.map((tag) => tag.name)).toEqual([
        "charlie",
        "bravo",
        "echo",
      ])
    })
  })

  describe("renumberPositions", () => {
    const seedOneToFour = async () =>
      await createTags([
        { name: "a", position: 1 },
        { name: "b", position: 2 },
        { name: "c", position: 3 },
        { name: "d", position: 4 },
        { name: "unset" },
      ])

    test("a tag moved up lands ahead of the one there, which shifts down", async () => {
      const tags = await seedOneToFour()
      const d = tags.find((tag) => tag.name === "d") as { id: string }
      await setPosition(d.id, 2)

      await renumber({ id: d.id, tie: "first" })

      expect(await positionsByName()).toEqual({
        a: 1,
        d: 2,
        b: 3,
        c: 4,
        unset: null,
      })
    })

    test("a tag moved down lands after the one there, which shifts up", async () => {
      const tags = await seedOneToFour()
      const a = tags.find((tag) => tag.name === "a") as { id: string }
      await setPosition(a.id, 3)

      await renumber({ id: a.id, tie: "last" })

      expect(await positionsByName()).toEqual({
        b: 1,
        c: 2,
        a: 3,
        d: 4,
        unset: null,
      })
    })

    test("a number past the end places the tag last", async () => {
      const tags = await seedOneToFour()
      const unset = tags.find((tag) => tag.name === "unset") as { id: string }
      await setPosition(unset.id, 99)

      await renumber({ id: unset.id, tie: "first" })

      expect((await positionsByName()).unset).toBe(5)
    })

    test("closes the gap of a cleared or deleted tag", async () => {
      const tags = await seedOneToFour()
      const b = tags.find((tag) => tag.name === "b") as { id: string }
      const c = tags.find((tag) => tag.name === "c") as { id: string }
      await setPosition(b.id, null)
      await database()
        .update(schema.tagModel)
        .set({ deletedAt: new Date() })
        .where(eq(schema.tagModel.id, c.id))

      await renumber()

      const positions = await positionsByName()
      expect(positions.a).toBe(1)
      expect(positions.d).toBe(2)
      expect(positions.b).toBeNull()
      // A deleted tag is not renumbered.
      expect(positions.c).toBe(3)
    })

    test("resolves duplicate positions by name", async () => {
      await createTags([
        { name: "y", position: 1 },
        { name: "x", position: 1 },
        { name: "z", position: 1 },
      ])

      await renumber()

      expect(await positionsByName()).toEqual({ x: 1, y: 2, z: 3 })
    })

    test("leaves another workspace's tags alone", async () => {
      await createTags([{ name: "mine", position: 5 }])
      await createTags(
        [{ name: "theirs", position: 5 }],
        fixture.otherWorkspaceId,
      )

      await renumber()

      expect(await positionsByName()).toEqual({ mine: 1 })
      expect(await positionsByName(fixture.otherWorkspaceId)).toEqual({
        theirs: 5,
      })
    })
  })
})
