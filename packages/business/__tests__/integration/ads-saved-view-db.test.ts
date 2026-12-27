// @vitest-environment node

/**
 * The saved-view service on a real database: who may read, create, change and
 * delete which view, a name that is taken, a stale change, and an old stored
 * config that still opens. Commits for real, so each test deletes its
 * workspace and users afterwards.
 */

import { db, eq, inArray, sql } from "@chatbotx.io/database/client"
import {
  adsSavedViewModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, describe, expect, test } from "vitest"
import { adsSavedViewService } from "../../src/ads-saved-view"
import type { SaveViewInput } from "../../src/ads-saved-view/schema"
import type { SavedViewActor } from "../../src/ads-saved-view/service"

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

const config: NonNullable<SaveViewInput["config"]> = {
  level: "campaign",
  sort: "name",
  direction: "asc",
  status: "active",
}

describe.skipIf(!realDatabaseUrl())("ads saved view service", () => {
  const workspaceIds: string[] = []
  const userIds: string[] = []

  afterEach(async () => {
    if (workspaceIds.length > 0) {
      await db
        .delete(workspaceModel)
        .where(inArray(workspaceModel.id, workspaceIds.splice(0)))
    }
    if (userIds.length > 0) {
      await db.delete(userModel).where(inArray(userModel.id, userIds.splice(0)))
    }
  })

  const seedUser = async (): Promise<string> => {
    const [user] = await db
      .insert(userModel)
      .values({ email: `ads-saved-view-${createId()}@example.test` })
      .returning({ id: userModel.id })
    userIds.push(user?.id ?? "")
    return user?.id ?? ""
  }

  const seed = async () => {
    const ownerId = await seedUser()
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `ads-saved-view-${createId()}`, ownerId })
      .returning({ id: workspaceModel.id })
    const workspaceId = workspace?.id ?? ""
    workspaceIds.push(workspaceId)
    const manager: SavedViewActor = { userId: ownerId, canManageAds: true }
    const analyst: SavedViewActor = {
      userId: await seedUser(),
      canManageAds: false,
    }
    const token: SavedViewActor = { userId: null, canManageAds: true }
    return { workspaceId, manager, analyst, token }
  }

  const list = async (
    workspaceId: string,
    actor: SavedViewActor,
    page = 1,
    perPage = 50,
  ) => await adsSavedViewService.list({ workspaceId, page, perPage }, actor)

  test("a manager shares a view, everyone who reads Ads sees it, only managers change or delete it", async () => {
    const { workspaceId, manager, analyst, token } = await seed()
    const shared = await adsSavedViewService.save(
      { workspaceId, name: "Active", visibility: "shared", config },
      manager,
    )

    for (const actor of [manager, analyst, token]) {
      const { data } = await list(workspaceId, actor)
      expect(data.map((view) => view.name)).toEqual(["Active"])
    }
    expect((await list(workspaceId, analyst)).data[0]?.canEdit).toBe(false)
    expect((await list(workspaceId, manager)).data[0]?.canEdit).toBe(true)

    await expect(
      adsSavedViewService.save(
        { workspaceId, id: shared.id, name: "X" },
        analyst,
      ),
    ).rejects.toMatchObject({ code: "savedViewManageRequired" })
    await expect(
      adsSavedViewService.delete({ workspaceId, id: shared.id }, analyst),
    ).rejects.toMatchObject({ code: "savedViewManageRequired" })
    await expect(
      adsSavedViewService.save(
        { workspaceId, name: "Mine", visibility: "shared", config },
        analyst,
      ),
    ).rejects.toMatchObject({ code: "savedViewManageRequired" })

    await adsSavedViewService.delete({ workspaceId, id: shared.id }, manager)
    expect((await list(workspaceId, manager)).total).toBe(0)
  })

  test("a personal view is only its owner's: invisible, unchangeable and undeletable for anyone else", async () => {
    const { workspaceId, manager, analyst, token } = await seed()
    const mine = await adsSavedViewService.save(
      { workspaceId, name: "Mine", visibility: "personal", config },
      analyst,
    )

    for (const actor of [manager, token]) {
      expect((await list(workspaceId, actor)).total).toBe(0)
      await expect(
        adsSavedViewService.save(
          { workspaceId, id: mine.id, name: "X" },
          actor,
        ),
      ).rejects.toMatchObject({ code: "notFound" })
      await expect(
        adsSavedViewService.delete({ workspaceId, id: mine.id }, actor),
      ).rejects.toMatchObject({ code: "notFound" })
    }
    // An analyst without `ads` still keeps and deletes their own view.
    expect((await list(workspaceId, analyst)).data[0]).toMatchObject({
      visibility: "personal",
      canEdit: true,
    })
    await adsSavedViewService.delete({ workspaceId, id: mine.id }, analyst)
    expect((await list(workspaceId, analyst)).total).toBe(0)
  })

  test("an API token keeps shared views and is refused a personal one", async () => {
    const { workspaceId, token } = await seed()
    await expect(
      adsSavedViewService.save(
        { workspaceId, name: "P", visibility: "personal", config },
        token,
      ),
    ).rejects.toMatchObject({ code: "savedViewPersonalNeedsMember" })
    await expect(
      adsSavedViewService.save(
        { workspaceId, name: "S", visibility: "shared", config },
        token,
      ),
    ).resolves.toMatchObject({ visibility: "shared" })
  })

  test("a view of another workspace is never reachable", async () => {
    const first = await seed()
    const second = await seed()
    const view = await adsSavedViewService.save(
      {
        workspaceId: first.workspaceId,
        name: "A",
        visibility: "shared",
        config,
      },
      first.manager,
    )
    await expect(
      adsSavedViewService.delete(
        { workspaceId: second.workspaceId, id: view.id },
        second.manager,
      ),
    ).rejects.toMatchObject({ code: "notFound" })
    expect((await list(second.workspaceId, second.manager)).total).toBe(0)
  })

  test("a name is taken per list whatever its case; renaming into a taken name and sharing into one are refused", async () => {
    const { workspaceId, manager } = await seed()
    await adsSavedViewService.save(
      { workspaceId, name: "Summer", visibility: "shared", config },
      manager,
    )
    await expect(
      adsSavedViewService.save(
        { workspaceId, name: "SUMMER", visibility: "shared", config },
        manager,
      ),
    ).rejects.toMatchObject({ code: "savedViewNameTaken" })

    const mine = await adsSavedViewService.save(
      { workspaceId, name: "summer", visibility: "personal", config },
      manager,
    )
    await expect(
      adsSavedViewService.save(
        { workspaceId, id: mine.id, visibility: "shared" },
        manager,
      ),
    ).rejects.toMatchObject({ code: "savedViewNameTaken" })
    const other = await adsSavedViewService.save(
      { workspaceId, name: "Winter", visibility: "personal", config },
      manager,
    )
    await expect(
      adsSavedViewService.save(
        { workspaceId, id: other.id, name: "Summer", visibility: "personal" },
        manager,
      ),
    ).rejects.toMatchObject({ code: "savedViewNameTaken" })
  })

  test("two creates of one name at once leave one view and one clear refusal", async () => {
    const { workspaceId, manager } = await seed()
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        adsSavedViewService.save(
          { workspaceId, name: "Race", visibility: "shared", config },
          manager,
        ),
      ),
    )
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1)
    const rejected = results.find((result) => result.status === "rejected")
    expect(rejected).toMatchObject({
      reason: { code: "savedViewNameTaken" },
    })
    expect((await list(workspaceId, manager)).total).toBe(1)
  })

  test("a rename leaves the config alone, a stale config change is refused with 'changed'", async () => {
    const { workspaceId, manager } = await seed()
    const view = await adsSavedViewService.save(
      { workspaceId, name: "Base", visibility: "shared", config },
      manager,
    )
    const renamed = await adsSavedViewService.save(
      { workspaceId, id: view.id, name: "Renamed" },
      manager,
    )
    expect(renamed).toMatchObject({ name: "Renamed", config: view.config })

    const updated = await adsSavedViewService.save(
      {
        workspaceId,
        id: view.id,
        config: { ...config, status: "paused" },
        expectedUpdatedAt: renamed.updatedAt,
      },
      manager,
    )
    expect(updated.config.status).toBe("paused")
    // The same stale copy again: someone else's newer change is not overwritten.
    await expect(
      adsSavedViewService.save(
        {
          workspaceId,
          id: view.id,
          config: { ...config, status: "archived" },
          expectedUpdatedAt: renamed.updatedAt,
        },
        manager,
      ),
    ).rejects.toMatchObject({ code: "savedViewChanged" })
    expect((await list(workspaceId, manager)).data[0]?.config.status).toBe(
      "paused",
    )
  })

  test("a new view needs name, visibility and config; a change needs something to change", async () => {
    const { workspaceId, manager } = await seed()
    await expect(
      adsSavedViewService.save({ workspaceId, name: "No config" }, manager),
    ).rejects.toMatchObject({ code: "savedViewIncomplete" })
    const view = await adsSavedViewService.save(
      { workspaceId, name: "V", visibility: "shared", config },
      manager,
    )
    await expect(
      adsSavedViewService.save({ workspaceId, id: view.id }, manager),
    ).rejects.toMatchObject({ code: "savedViewIncomplete" })
  })

  test("an old view with a removed status, a removed column and a removed sort key still opens, naming what was reset", async () => {
    const { workspaceId, manager } = await seed()
    await db.insert(adsSavedViewModel).values({
      workspaceId,
      ownerUserId: null,
      name: "Old",
      config: {
        level: "adSet",
        network: "meta",
        adAccountId: "act_gone",
        status: "retired",
        q: "summer",
        sort: "spendRank",
        direction: "desc",
        columns: ["budget", "legacyColumn", "bid"],
        somethingElse: true,
      },
    })

    const { data } = await list(workspaceId, manager)
    expect(data[0]).toMatchObject({
      name: "Old",
      ignored: ["status", "sort", "columns"],
      config: {
        level: "adSet",
        network: "meta",
        adAccountId: "act_gone",
        q: "summer",
        sort: "name",
        direction: "desc",
        columns: ["budget", "bid"],
      },
    })
    expect(data[0]?.config.status).toBeUndefined()

    // Renaming it never rewrites the old config, so nothing else is lost.
    await adsSavedViewService.save(
      { workspaceId, id: data[0]?.id, name: "Old, renamed" },
      manager,
    )
    const [row] = await db
      .select({ config: adsSavedViewModel.config })
      .from(adsSavedViewModel)
      .where(eq(adsSavedViewModel.workspaceId, workspaceId))
    expect(row?.config).toMatchObject({
      status: "retired",
      somethingElse: true,
    })
  })

  test("one malformed stored config never fails the list of the others", async () => {
    const { workspaceId, manager } = await seed()
    await adsSavedViewService.save(
      { workspaceId, name: "Good", visibility: "shared", config },
      manager,
    )
    await db.execute(
      sql`INSERT INTO "AdsSavedView" ("id", "workspaceId", "name", "config") VALUES
        (${createId()}, ${workspaceId}, 'Json null', 'null'::jsonb),
        (${createId()}, ${workspaceId}, 'Json array', '[1,2]'::jsonb),
        (${createId()}, ${workspaceId}, 'Repeated column', ${JSON.stringify({ columns: new Array(8).fill("budget") })}::jsonb)`,
    )

    const { data } = await list(workspaceId, manager)
    expect(data.map((view) => view.name)).toEqual([
      "Good",
      "Json array",
      "Json null",
      "Repeated column",
    ])
    expect(data.find((view) => view.name === "Json null")?.config).toEqual({
      level: "campaign",
      sort: "name",
      direction: "asc",
    })
    expect(
      data.find((view) => view.name === "Repeated column")?.config.columns,
    ).toEqual(["budget"])
  })

  test("the list is paged with no cap on how many views exist", async () => {
    const { workspaceId, manager } = await seed()
    for (let index = 0; index < 7; index++) {
      await adsSavedViewService.save(
        { workspaceId, name: `View ${index}`, visibility: "shared", config },
        manager,
      )
    }
    const first = await list(workspaceId, manager, 1, 3)
    const last = await list(workspaceId, manager, 3, 3)
    expect(first).toMatchObject({ total: 7, page: 1, perPage: 3 })
    expect(first.data).toHaveLength(3)
    expect(last.data.map((view) => view.name)).toEqual(["View 6"])
  })
})
