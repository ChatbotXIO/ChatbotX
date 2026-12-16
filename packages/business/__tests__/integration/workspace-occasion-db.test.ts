// @vitest-environment node

/**
 * Own dates against a real Postgres: the 50-per-workspace limit holds when many
 * requests arrive together, and a workspace only ever sees its own rows. Needs
 * migration `add_workspace_occasion` applied.
 */

import { db, eq } from "@chatbotx.io/database/client"
import { userModel, workspaceModel } from "@chatbotx.io/database/schema"
import { afterEach, describe, expect, test } from "vitest"
import { workspaceOccasionService } from "../../src/workspace-occasion/service"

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

const date = (name: string) => ({
  day: 5,
  month: 3,
  name,
  repeatsYearly: true,
  year: null,
})

describe.skipIf(!realDatabaseUrl())("workspace occasion service", () => {
  const created: { userId: string; workspaceId: string }[] = []

  afterEach(async () => {
    for (const { workspaceId, userId } of created.splice(0)) {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  const makeWorkspace = async () => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `occasion-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `occasion-${suffix}`, ownerId: user.id })
      .returning({ id: workspaceModel.id })
    created.push({ userId: user.id, workspaceId: workspace.id })
    return workspace.id
  }

  test("returns only the dates of the asking workspace", async () => {
    const [a, b] = [await makeWorkspace(), await makeWorkspace()]
    await workspaceOccasionService.create({
      values: date("A"),
      workspaceId: a,
    })
    await workspaceOccasionService.create({
      values: date("B"),
      workspaceId: b,
    })

    expect((await workspaceOccasionService.list(a)).map((o) => o.name)).toEqual(
      ["A"],
    )
    expect(
      await workspaceOccasionService
        .update({
          id: (await workspaceOccasionService.list(b))[0].id,
          values: date("hijack"),
          workspaceId: a,
        })
        .catch((error: { httpStatusCode: number }) => error.httpStatusCode),
    ).toBe(404)
  })

  test("updating or deleting a date through another workspace is a 404 and changes nothing", async () => {
    const [a, b] = [await makeWorkspace(), await makeWorkspace()]
    const mine = await workspaceOccasionService.create({
      values: date("Mine"),
      workspaceId: a,
    })

    await expect(
      workspaceOccasionService.update({
        id: mine.id,
        values: date("Hijacked"),
        workspaceId: b,
      }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
    await workspaceOccasionService.delete({ id: mine.id, workspaceId: b })

    expect(await workspaceOccasionService.list(a)).toEqual([mine])
    expect(await workspaceOccasionService.list(b)).toEqual([])
  })

  test("two requests at 49 dates let only one through", async () => {
    const workspaceId = await makeWorkspace()
    for (let i = 0; i < 49; i++) {
      await workspaceOccasionService.create({
        values: date(`d${i}`),
        workspaceId,
      })
    }

    const results = await Promise.allSettled([
      workspaceOccasionService.create({ values: date("x"), workspaceId }),
      workspaceOccasionService.create({ values: date("y"), workspaceId }),
    ])

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    expect(await workspaceOccasionService.list(workspaceId)).toHaveLength(50)
  })
})
