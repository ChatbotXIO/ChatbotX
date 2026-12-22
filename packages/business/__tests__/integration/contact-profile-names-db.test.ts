// @vitest-environment node

/**
 * A contact's full name (`displayName`) through the contact service on a real
 * Postgres, with the "Contact_1_mark_display_name" / "Contact_2_compute_full_name"
 * triggers: every business writer, and the one guarded write
 * (`updateProfileUnlessNamesEdited`) that lets a channel lookup correct names
 * without ever replacing what a member edited. The guard sits in the UPDATE, so
 * the "member edit after the lookup read the contact" cases run the write
 * against a row changed since a stale snapshot was taken.
 *
 * Commits for real, so each test deletes its workspace and owner afterwards.
 * Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { db, eq } from "@chatbotx.io/database/client"
import {
  contactModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, describe, expect, test, vi } from "vitest"

vi.hoisted(() => {
  process.env.DATABASE_POOL_MAX ??= "2"
})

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

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@chatbotx.io/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/events")>()),
  emitContactInfoUpdated: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("../../src/audit/dispatcher", () => ({
  dispatchAuditRecord: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("../../src/platform/realtime-broadcast", () => ({
  queueWorkspaceRealtimeEvent: vi.fn().mockResolvedValue(undefined),
}))

const { contactService } = await import("../../src/contact")

type NameRow = {
  firstName: string | null
  lastName: string | null
  displayName: string | null
  fullName: string | null
}

// What Facebook returned for the reported customer: the full name and the
// parts do not join back into it.
const CHANNEL = {
  firstName: "Bence",
  lastName: "Nagy",
  displayName: "Nagy Laszlo Bence",
}
// What a coexist import stored from the same name: cut at the first space.
const GUESSED = {
  firstName: "Nagy",
  lastName: "Laszlo Bence",
  displayName: "Nagy Laszlo Bence",
}

describe.skipIf(!realDatabaseUrl())("contact full name writers", () => {
  const created: { workspaceId: string; userId: string }[] = []

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const { workspaceId, userId } of created.splice(0)) {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  const seed = async (
    values: Partial<typeof contactModel.$inferInsert> = {},
  ) => {
    vi.spyOn(contactService, "invalidate").mockResolvedValue(undefined)
    const suffix = createId()
    const [owner] = await db
      .insert(userModel)
      .values({ email: `names-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `names-${suffix}`, ownerId: owner.id })
      .returning({ id: workspaceModel.id })
    created.push({ workspaceId: workspace.id, userId: owner.id })
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId: workspace.id, ...values })
      .returning()
    return {
      workspaceId: workspace.id,
      contact,
      ctx: { workspaceId: workspace.id, id: contact.id },
    }
  }

  const rowOf = async (id: string): Promise<NameRow | undefined> =>
    await db.query.contactModel.findFirst({
      where: { id },
      columns: {
        firstName: true,
        lastName: true,
        displayName: true,
        fullName: true,
      },
    })

  describe("writers", () => {
    test("insert stores a full name trimmed JavaScript-style and shows it", async () => {
      const { workspaceId } = await seed()

      const inserted = await contactService.insert({
        workspaceId,
        data: {
          firstName: "Bence",
          lastName: "Nagy",
          displayName: "\u00A0Nagy Laszlo Bence\u3000",
        },
      })

      expect(await rowOf(inserted.id)).toEqual({
        firstName: "Bence",
        lastName: "Nagy",
        displayName: "Nagy Laszlo Bence",
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("insert stores a blank full name as none, so first + last shows", async () => {
      const { workspaceId } = await seed()

      const inserted = await contactService.insert({
        workspaceId,
        data: { firstName: "Bence", lastName: "Nagy", displayName: "\u00A0 " },
      })

      expect(await rowOf(inserted.id)).toMatchObject({
        displayName: null,
        fullName: "Bence Nagy",
      })
    })

    test("update that clears the full name goes back to first + last", async () => {
      const { ctx } = await seed({ ...CHANNEL })

      await contactService.update(ctx, { displayName: "\u00A0" })

      expect(await rowOf(ctx.id)).toMatchObject({
        displayName: null,
        fullName: "Bence Nagy",
      })
    })

    test("the full_name system field splits into first/last and stores the exact text", async () => {
      const { ctx } = await seed({ firstName: "Old", lastName: "Name" })

      await contactService.applyRichSystemFields({
        workspaceId: ctx.workspaceId,
        contactId: ctx.id,
        fields: { full_name: "  Nagy Laszlo Bence " },
        provenance: "customerProvided",
      })

      expect(await rowOf(ctx.id)).toEqual({
        firstName: "Nagy",
        lastName: "Laszlo Bence",
        displayName: "Nagy Laszlo Bence",
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("a first_name mapped after full_name leaves first + last showing", async () => {
      const { ctx } = await seed()

      await contactService.applyRichSystemFields({
        workspaceId: ctx.workspaceId,
        contactId: ctx.id,
        fields: { full_name: "Nagy Laszlo Bence", first_name: "Bob" },
        provenance: "customerProvided",
      })

      expect(await rowOf(ctx.id)).toMatchObject({
        displayName: null,
        fullName: "Bob Laszlo Bence",
      })
    })

    test("unsetting the full_name system field clears every name", async () => {
      const { ctx } = await seed({ ...CHANNEL })

      await contactService.unsetRichSystemFieldByKey({
        workspaceId: ctx.workspaceId,
        contactId: ctx.id,
        fieldName: "full_name",
      })

      expect(await rowOf(ctx.id)).toEqual({
        firstName: null,
        lastName: null,
        displayName: null,
        fullName: null,
      })
    })

    describe("updateFieldsAndCustomFields", () => {
      const write = async (
        ctx: { workspaceId: string; id: string },
        input: Record<string, string>,
      ) =>
        await contactService.updateFieldsAndCustomFields(
          ctx,
          input,
          "operatorEntered",
        )

      test("sets a full name above the parts", async () => {
        const { ctx } = await seed({ firstName: "Bence", lastName: "Nagy" })

        await write(ctx, { fullName: "Nagy Laszlo Bence" })

        expect(await rowOf(ctx.id)).toMatchObject({
          firstName: "Bence",
          lastName: "Nagy",
          fullName: "Nagy Laszlo Bence",
        })
      })
    })

    describe("upsertByIdentifier on an existing contact", () => {
      const upsert = async (
        id: string,
        workspaceId: string,
        data: Parameters<typeof contactService.upsertByIdentifier>[0]["data"],
      ) =>
        await contactService.upsertByIdentifier({
          workspaceId,
          identifier: `id:${id}`,
          data,
          source: "api",
        })

      test("a full name that echoes the name shown is not frozen", async () => {
        const { ctx, workspaceId } = await seed({
          firstName: "Bence",
          lastName: "Nagy",
        })

        await upsert(ctx.id, workspaceId, {
          firstName: "Bence",
          lastName: "Nagy",
          displayName: "Bence Nagy",
        })

        expect(await rowOf(ctx.id)).toMatchObject({
          displayName: null,
          fullName: "Bence Nagy",
        })
      })

      test("the stored full name sent with the same parts survives a part changed meanwhile", async () => {
        const { ctx, workspaceId } = await seed({ ...CHANNEL })
        const updateWithInfo =
          contactService.updateWithInfo.bind(contactService)
        // Another writer changes a part after this upsert has read the contact.
        vi.spyOn(contactService, "updateWithInfo").mockImplementationOnce(
          async (...args) => {
            await db
              .update(contactModel)
              .set({ firstName: "Bob" })
              .where(eq(contactModel.id, ctx.id))
            return await updateWithInfo(...args)
          },
        )

        await upsert(ctx.id, workspaceId, { ...CHANNEL })

        expect(await rowOf(ctx.id)).toMatchObject({
          firstName: "Bence",
          displayName: "Nagy Laszlo Bence",
          fullName: "Nagy Laszlo Bence",
        })
      })

      test("a changed part with the same full name keeps the full name", async () => {
        const { ctx, workspaceId } = await seed({ ...CHANNEL })

        await upsert(ctx.id, workspaceId, {
          firstName: "Bob",
          displayName: "Nagy Laszlo Bence",
        })

        expect(await rowOf(ctx.id)).toMatchObject({
          firstName: "Bob",
          displayName: "Nagy Laszlo Bence",
          fullName: "Nagy Laszlo Bence",
        })
      })
    })

    describe("updateIfProfileNameEmpty", () => {
      test("fills a contact that has no name at all with the channel's full name", async () => {
        const { ctx } = await seed()

        const updated = await contactService.updateIfProfileNameEmpty(ctx, {
          ...CHANNEL,
        })

        expect(updated).toMatchObject({ fullName: "Nagy Laszlo Bence" })
      })

      test("a contact with only a full name already has a name", async () => {
        const { ctx } = await seed({ displayName: "Nagy Laszlo Bence" })

        await expect(
          contactService.updateIfProfileNameEmpty(ctx, { ...CHANNEL }),
        ).resolves.toBeUndefined()
        expect(await rowOf(ctx.id)).toMatchObject({
          firstName: null,
          fullName: "Nagy Laszlo Bence",
        })
      })
    })
  })

  describe("updateProfileUnlessNamesEdited, guessedOnly (the automatic lookup)", () => {
    const correct = async (ctx: { workspaceId: string; id: string }) =>
      await contactService.updateProfileUnlessNamesEdited(ctx, {
        update: CHANNEL,
        mode: "guessedOnly",
      })

    test("replaces a guessed split with the channel's parts and keeps the full name", async () => {
      const { ctx } = await seed({ ...GUESSED })

      await expect(correct(ctx)).resolves.toMatchObject({
        firstName: "Bence",
        lastName: "Nagy",
      })
      expect(await rowOf(ctx.id)).toEqual({
        firstName: "Bence",
        lastName: "Nagy",
        displayName: "Nagy Laszlo Bence",
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("a second lookup finds nothing left to correct", async () => {
      const { ctx } = await seed({ ...GUESSED })
      await correct(ctx)

      await expect(correct(ctx)).resolves.toBeUndefined()
    })

    test("leaves a member's part edit alone, even though it started from a guess", async () => {
      const { ctx } = await seed({ ...GUESSED })
      // The lookup read the contact as guessed; a member edits the first name
      // before its write lands. The edit drops the full name.
      await contactService.update(ctx, { firstName: "Bob" })

      await expect(correct(ctx)).resolves.toBeUndefined()
      expect(await rowOf(ctx.id)).toMatchObject({
        firstName: "Bob",
        displayName: null,
      })
    })

    test("leaves a full name a member typed alone when the channel gives another", async () => {
      const { ctx } = await seed({
        firstName: "Bob",
        lastName: "Smith",
        displayName: "Bob Smith",
      })

      await expect(correct(ctx)).resolves.toBeUndefined()
      expect(await rowOf(ctx.id)).toMatchObject({ firstName: "Bob" })
    })

    test("a channel giving one part replaces the pair, the missing one becomes empty", async () => {
      const { ctx } = await seed({ ...GUESSED })

      await contactService.updateProfileUnlessNamesEdited(ctx, {
        update: { firstName: "Bence", displayName: "Nagy Laszlo Bence" },
        mode: "guessedOnly",
      })

      expect(await rowOf(ctx.id)).toEqual({
        firstName: "Bence",
        lastName: null,
        displayName: "Nagy Laszlo Bence",
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("a channel giving only a full name never matches, so no UPDATE runs", async () => {
      const { ctx } = await seed({ ...GUESSED })

      await expect(
        contactService.updateProfileUnlessNamesEdited(ctx, {
          update: { displayName: "Nagy Laszlo Bence" },
          mode: "guessedOnly",
        }),
      ).resolves.toBeUndefined()
      expect(await rowOf(ctx.id)).toMatchObject({
        firstName: "Nagy",
        lastName: "Laszlo Bence",
      })
    })

    test("writes nothing when the parts already equal the channel's", async () => {
      const { ctx } = await seed({ ...CHANNEL })

      await expect(correct(ctx)).resolves.toBeUndefined()
    })

    test("never fills a contact that has no full name", async () => {
      const { ctx } = await seed({
        firstName: "Nagy",
        lastName: "Laszlo Bence",
      })

      await expect(correct(ctx)).resolves.toBeUndefined()
      expect(await rowOf(ctx.id)).toMatchObject({ displayName: null })
    })

    test.each([
      "guessedOnly",
      "notEdited",
    ] as const)("%s does not touch a contact of another workspace", async (mode) => {
      const { contact } = await seed({ ...GUESSED })

      await expect(
        contactService.updateProfileUnlessNamesEdited(
          { workspaceId: createId(), id: contact.id },
          { update: CHANNEL, mode },
        ),
      ).resolves.toBeUndefined()
      expect(await rowOf(contact.id)).toMatchObject({ firstName: "Nagy" })
    })

    test.each([
      "guessedOnly",
      "notEdited",
    ] as const)("%s writes nothing for a contact outside the caller's scope (reassigned while the lookup ran)", async (mode) => {
      const { ctx } = await seed({ ...GUESSED })

      await expect(
        contactService.updateProfileUnlessNamesEdited(
          { ...ctx, accessScope: { restrictToAssignedUserId: createId() } },
          { update: CHANNEL, mode },
        ),
      ).resolves.toBeUndefined()
      expect(await rowOf(ctx.id)).toMatchObject({
        firstName: "Nagy",
        lastName: "Laszlo Bence",
      })
    })
  })

  describe("updateProfileUnlessNamesEdited, notEdited (the explicit refresh)", () => {
    const refresh = async (
      ctx: { workspaceId: string; id: string },
      update: Parameters<
        typeof contactService.updateProfileUnlessNamesEdited
      >[1]["update"] = CHANNEL,
      avatar?: { value: string; seen: string | null },
    ) =>
      await contactService.updateProfileUnlessNamesEdited(ctx, {
        update,
        mode: "notEdited",
        avatar,
      })

    test.each([
      [
        "fills the full name of a contact whose parts already equal the channel's",
        { firstName: "Bence", lastName: "Nagy" },
      ],
      [
        "replaces a guessed split stored before the full name existed",
        { firstName: "Nagy", lastName: "Laszlo Bence" },
      ],
      ["replaces a guessed split stored with its full name", { ...GUESSED }],
    ])("%s", async (_title, stored) => {
      const { ctx } = await seed(stored)

      await refresh(ctx)

      expect(await rowOf(ctx.id)).toEqual({
        firstName: "Bence",
        lastName: "Nagy",
        displayName: "Nagy Laszlo Bence",
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("a channel giving one part replaces the pair, the missing one becomes empty", async () => {
      const { ctx } = await seed({ ...GUESSED })

      await refresh(ctx, {
        firstName: "Bence",
        displayName: "Nagy Laszlo Bence",
      })

      expect(await rowOf(ctx.id)).toMatchObject({
        firstName: "Bence",
        lastName: null,
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("a channel giving only a full name sets it while the stored parts join into it, and leaves the parts", async () => {
      const { ctx } = await seed({
        firstName: "Nagy",
        lastName: "Laszlo Bence",
      })

      await refresh(ctx, { displayName: "Nagy Laszlo Bence" })

      expect(await rowOf(ctx.id)).toEqual({
        firstName: "Nagy",
        lastName: "Laszlo Bence",
        displayName: "Nagy Laszlo Bence",
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("a channel giving only a full name does not override parts that do not join into it", async () => {
      const { ctx } = await seed({ firstName: "Bence", lastName: "Nagy" })

      await refresh(ctx, { displayName: "Nagy Laszlo Bence" })

      expect(await rowOf(ctx.id)).toMatchObject({
        displayName: null,
        fullName: "Bence Nagy",
      })
    })

    test("a channel giving only a full name fills a contact with no name", async () => {
      const { ctx } = await seed()

      await refresh(ctx, { displayName: "Nagy Laszlo Bence" })

      expect(await rowOf(ctx.id)).toMatchObject({
        firstName: null,
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("fills a contact that has no name", async () => {
      const { ctx } = await seed()

      await refresh(ctx)

      expect(await rowOf(ctx.id)).toMatchObject({
        firstName: "Bence",
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("keeps a first name a member edited", async () => {
      const { ctx } = await seed({ ...CHANNEL })
      await contactService.update(ctx, { firstName: "Bob" })

      const written = await refresh(ctx)

      // Still a match, so the explicit refresh reports updated and starts its cooldown.
      expect(written).toMatchObject({ firstName: "Bob", displayName: null })
      expect(await rowOf(ctx.id)).toMatchObject({
        firstName: "Bob",
        displayName: null,
        fullName: "Bob Nagy",
      })
    })

    test("keeps a full name a member typed", async () => {
      const { ctx } = await seed({ ...CHANNEL })
      await contactService.update(ctx, { displayName: "Mr. Bence" })

      await refresh(ctx)

      expect(await rowOf(ctx.id)).toMatchObject({
        firstName: "Bence",
        displayName: "Mr. Bence",
        fullName: "Mr. Bence",
      })
    })

    test("keeps names a member edited before the stale refresh wrote", async () => {
      // The refresh read a contact still equal to the channel's, then a member
      // edited the last name; the guard is decided by the row at write time.
      const { ctx } = await seed({ firstName: "Bence", lastName: "Nagy" })
      await contactService.update(ctx, { lastName: "Nguyen" })

      await refresh(ctx)

      expect(await rowOf(ctx.id)).toMatchObject({
        lastName: "Nguyen",
        displayName: null,
      })
    })

    test("the automatic names-only write (guardInWhere) matches no row for edited names: no write, no cache invalidation", async () => {
      const { ctx } = await seed({ ...CHANNEL })
      await contactService.update(ctx, { firstName: "Bob" })
      const invalidate = vi.spyOn(contactService, "invalidate")
      invalidate.mockClear()

      await expect(
        contactService.updateProfileUnlessNamesEdited(ctx, {
          update: CHANNEL,
          mode: "notEdited",
          guardInWhere: true,
        }),
      ).resolves.toBeUndefined()

      expect(invalidate).not.toHaveBeenCalled()
      expect(await rowOf(ctx.id)).toMatchObject({
        firstName: "Bob",
        displayName: null,
      })
    })

    test("the automatic names-only write still fills the full name of an unedited contact", async () => {
      const { ctx } = await seed({ firstName: "Bence", lastName: "Nagy" })

      await contactService.updateProfileUnlessNamesEdited(ctx, {
        update: CHANNEL,
        mode: "notEdited",
        guardInWhere: true,
      })

      expect(await rowOf(ctx.id)).toMatchObject({
        displayName: "Nagy Laszlo Bence",
      })
    })

    test("replaces the avatar and fills only the empty details", async () => {
      const { ctx } = await seed({
        ...CHANNEL,
        avatar: "public/space/1/avatars/old",
        gender: "female",
        locale: "vi_VN",
      })

      await refresh(
        ctx,
        {
          ...CHANNEL,
          gender: "male",
          locale: "en_US",
          timezone: "Asia/Bangkok",
        },
        {
          value: "public/space/1/avatars/new",
          seen: "public/space/1/avatars/old",
        },
      )

      expect(
        await db.query.contactModel.findFirst({
          where: { id: ctx.id },
          columns: {
            avatar: true,
            gender: true,
            locale: true,
            timezone: true,
          },
        }),
      ).toEqual({
        avatar: "public/space/1/avatars/new",
        gender: "female",
        locale: "vi_VN",
        timezone: "Asia/Bangkok",
      })
    })

    test("fills a locale and timezone cleared to an empty string, never a populated one", async () => {
      const { ctx } = await seed({ ...CHANNEL, locale: "", timezone: "" })

      await refresh(ctx, {
        ...CHANNEL,
        locale: "en_US",
        timezone: "Asia/Bangkok",
      })
      await refresh(ctx, {
        ...CHANNEL,
        locale: "fr_FR",
        timezone: "Europe/Paris",
      })

      expect(
        await db.query.contactModel.findFirst({
          where: { id: ctx.id },
          columns: { locale: true, timezone: true },
        }),
      ).toEqual({ locale: "en_US", timezone: "Asia/Bangkok" })
    })

    describe("avatar guard (seenAvatar)", () => {
      const refreshSeeing = async (
        ctx: { workspaceId: string; id: string },
        seenAvatar: string | null,
      ) =>
        await contactService.updateProfileUnlessNamesEdited(ctx, {
          update: CHANNEL,
          mode: "notEdited",
          avatar: { value: "public/space/1/avatars/new", seen: seenAvatar },
        })

      const storedAvatar = async (id: string) =>
        (
          await db.query.contactModel.findFirst({
            where: { id },
            columns: { avatar: true },
          })
        )?.avatar

      test("replaces the avatar while it is still the one that was read", async () => {
        const { ctx } = await seed({
          ...CHANNEL,
          avatar: "public/space/1/avatars/old",
        })

        await refreshSeeing(ctx, "public/space/1/avatars/old")

        expect(await storedAvatar(ctx.id)).toBe("public/space/1/avatars/new")
      })

      test("sets it on a contact that had none when none was read", async () => {
        const { ctx } = await seed({ ...CHANNEL })

        await refreshSeeing(ctx, null)

        expect(await storedAvatar(ctx.id)).toBe("public/space/1/avatars/new")
      })

      test("keeps an avatar stored since it was read, and still writes the names", async () => {
        const { ctx } = await seed({
          firstName: "Bence",
          lastName: "Nagy",
          avatar: "public/space/1/contacts/c/avatar/by-hand",
        })

        const written = await refreshSeeing(ctx, "public/space/1/avatars/old")

        expect(written?.avatar).toBe("public/space/1/contacts/c/avatar/by-hand")
        expect(await storedAvatar(ctx.id)).toBe(
          "public/space/1/contacts/c/avatar/by-hand",
        )
        expect(await rowOf(ctx.id)).toMatchObject({
          fullName: "Nagy Laszlo Bence",
        })
      })

      test("keeps an avatar set while none was read", async () => {
        const { ctx } = await seed({
          ...CHANNEL,
          avatar: "public/space/1/avatars/concurrent",
        })

        await refreshSeeing(ctx, null)

        expect(await storedAvatar(ctx.id)).toBe(
          "public/space/1/avatars/concurrent",
        )
      })
    })

    test("a contact deleted between the scoped read and the write returns undefined", async () => {
      const { ctx } = await seed({ ...CHANNEL })
      const findById = contactService.findById.bind(contactService)
      vi.spyOn(contactService, "findById").mockImplementationOnce(
        async (props) => {
          const found = await findById(props)
          await db.delete(contactModel).where(eq(contactModel.id, ctx.id))
          return found
        },
      )

      await expect(
        contactService.updateProfileUnlessNamesEdited(ctx, {
          update: CHANNEL,
          mode: "notEdited",
          avatar: { value: "x", seen: null },
        }),
      ).resolves.toBeUndefined()
      expect(await rowOf(ctx.id)).toBeUndefined()
    })
  })

  describe("a cache invalidation failure after the write", () => {
    // The row is committed and may reference an uploaded avatar: the failure
    // must neither reject (the refresh would delete that avatar and report
    // failed) nor hide the written row.
    test("updateIfProfileNameEmpty still returns the written row", async () => {
      const { ctx } = await seed()
      vi.spyOn(contactService, "invalidate").mockRejectedValue(
        new Error("redis down"),
      )

      await expect(
        contactService.updateIfProfileNameEmpty(ctx, {
          ...CHANNEL,
          avatar: "contacts/avatar.jpg",
        }),
      ).resolves.toMatchObject({
        fullName: "Nagy Laszlo Bence",
        avatar: "contacts/avatar.jpg",
      })
      expect(await rowOf(ctx.id)).toMatchObject({
        fullName: "Nagy Laszlo Bence",
      })
    })

    test("updateProfileUnlessNamesEdited still returns the written row", async () => {
      const { ctx } = await seed({ ...GUESSED })
      vi.spyOn(contactService, "invalidate").mockRejectedValue(
        new Error("redis down"),
      )

      await expect(
        contactService.updateProfileUnlessNamesEdited(ctx, {
          update: CHANNEL,
          mode: "notEdited",
          avatar: { value: "contacts/avatar.jpg", seen: null },
        }),
      ).resolves.toMatchObject({
        firstName: "Bence",
        avatar: "contacts/avatar.jpg",
      })
    })
  })
})
