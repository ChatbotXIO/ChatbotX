// @vitest-environment node

/**
 * `contactService.fillEmptyProfileDetails` on a real PostgreSQL: the details are
 * written only while gender, locale and timezone are all NULL. Commits for real,
 * so the workspace and owner are deleted afterwards. Skipped unless
 * `DATABASE_URL` points at a reachable database.
 */

import { db, eq } from "@chatbotx.io/database/client"
import {
  contactModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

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

const { contactService } = await import("../../src/contact")

describe.skipIf(!realDatabaseUrl())("fillEmptyProfileDetails", () => {
  let workspaceId = ""
  let userId = ""

  beforeEach(async () => {
    vi.spyOn(contactService, "invalidate").mockResolvedValue(undefined)
    const suffix = createId()
    const [owner] = await db
      .insert(userModel)
      .values({ email: `fill-${suffix}@example.test` })
      .returning({ id: userModel.id })
    userId = owner.id
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `fill-${suffix}`, ownerId: userId })
      .returning({ id: workspaceModel.id })
    workspaceId = workspace.id
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, userId))
  })

  const fill = async (stored: Partial<typeof contactModel.$inferInsert>) => {
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId, firstName: "Jane", ...stored })
      .returning({ id: contactModel.id })
    await contactService.fillEmptyProfileDetails(
      { workspaceId, id: contact.id },
      { gender: "female", locale: "vi_VN", timezone: "+07:00" },
    )
    return await db.query.contactModel.findFirst({
      where: { id: contact.id },
      columns: { firstName: true, gender: true, locale: true, timezone: true },
    })
  }

  test("fills every empty detail and leaves the name alone", async () => {
    expect(await fill({})).toEqual({
      firstName: "Jane",
      gender: "female",
      locale: "vi_VN",
      timezone: "+07:00",
    })
  })

  test("writes nothing once any detail is known", async () => {
    expect(await fill({ gender: "unknown" })).toEqual({
      firstName: "Jane",
      gender: "unknown",
      locale: null,
      timezone: null,
    })
  })

  test("writes nothing for a contact of another workspace and leaves it unchanged", async () => {
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId })
      .returning({ id: contactModel.id })

    await expect(
      contactService.fillEmptyProfileDetails(
        { workspaceId: createId(), id: contact.id },
        { gender: "female" },
      ),
    ).resolves.toBeUndefined()
    await expect(
      db.query.contactModel.findFirst({
        where: { id: contact.id },
        columns: { gender: true },
      }),
    ).resolves.toEqual({ gender: null })
  })
})
