// @vitest-environment node

/**
 * The claim of presigned message-attachment uploads on a real database: of two
 * parallel claims on one upload exactly one wins, a claim that includes a used
 * upload changes nothing, and a caller with no user only sees rows with no
 * user. The rows are committed (two sessions must see them), so the case
 * removes its workspace afterwards. Skipped unless `DATABASE_URL` points at a
 * reachable database; run it with `pnpm --filter @chatbotx.io/database
 * test:db:parallel file-message-attachment-claim`.
 */

import { eq } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { db } from "../../src/client"
import { fileRepository } from "../../src/repositories/file/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()
const SUB_TYPE = "messageAttachment"

describe.skipIf(!databaseUrl)("message attachment upload claims", () => {
  test("claims are exclusive, all or none, and scoped to the owner", async () => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [owner] = await db
      .insert(schema.userModel)
      .values({ email: `claim-${suffix}@example.test` })
      .returning({ id: schema.userModel.id })
    const [workspace] = await db
      .insert(schema.workspaceModel)
      .values({ name: `claim-${suffix}`, ownerId: owner.id })
      .returning({ id: schema.workspaceModel.id })
    const workspaceId = workspace.id
    const tmp = (name: string) => `tmp/claim-test/${suffix}/${name}`
    const final = (name: string) => `public/claim-test/${suffix}/${name}`

    const upload = async (name: string, userId: string | null) => {
      const row = await fileRepository.create({
        workspaceId,
        userId,
        contextType: "generic",
        subType: SUB_TYPE,
        path: tmp(name),
        fileName: `${name}.pdf`,
        mimeType: "application/pdf",
        status: "pending",
      })
      return row.id
    }
    const claim = (ids: string[], names: string[]) =>
      fileRepository.claimMessageAttachmentUploads({
        workspaceId,
        subType: SUB_TYPE,
        claims: ids.map((id, index) => ({
          id,
          path: final(names[index] ?? id),
          size: 10 + index,
        })),
      })
    const rowOf = async (id: string) => {
      const [row] = await db
        .select()
        .from(schema.fileModel)
        .where(eq(schema.fileModel.id, id))
      return row
    }

    try {
      // A send of File Manager files only has no upload to claim: the empty
      // `CASE … END` it would build is invalid SQL.
      await expect(claim([], [])).resolves.toEqual({ claimed: true })

      // Two parallel claims on one upload: one winner, the loser is told which.
      const contested = await upload("contested", owner.id)
      const results = await Promise.all([
        claim([contested], ["contested"]),
        claim([contested], ["contested"]),
      ])
      expect(results.filter((result) => result.claimed)).toHaveLength(1)
      expect(results.find((result) => !result.claimed)).toEqual({
        claimed: false,
        uploadId: contested,
      })
      expect(await rowOf(contested)).toMatchObject({
        status: "uploaded",
        path: final("contested"),
        fileSize: "10",
      })

      // One used upload among fresh ones: nothing is claimed.
      const freshA = await upload("fresh-a", owner.id)
      const freshB = await upload("fresh-b", owner.id)
      const mixed = await claim(
        [freshA, contested, freshB],
        ["fresh-a", "contested", "fresh-b"],
      )
      expect(mixed).toEqual({ claimed: false, uploadId: contested })
      expect(await rowOf(freshA)).toMatchObject({
        status: "pending",
        path: tmp("fresh-a"),
      })
      expect(await rowOf(freshB)).toMatchObject({
        status: "pending",
        path: tmp("fresh-b"),
      })

      // Several fresh uploads claim together, each with its own path and size.
      await expect(
        claim([freshA, freshB], ["fresh-a", "fresh-b"]),
      ).resolves.toEqual({ claimed: true })
      expect(await rowOf(freshA)).toMatchObject({
        status: "uploaded",
        path: final("fresh-a"),
        fileSize: "10",
      })
      expect(await rowOf(freshB)).toMatchObject({
        status: "uploaded",
        path: final("fresh-b"),
        fileSize: "11",
      })

      // A repeated id is refused as used and changes nothing.
      const twice = await upload("twice", owner.id)
      await expect(claim([twice, twice], ["twice", "twice"])).resolves.toEqual({
        claimed: false,
        uploadId: twice,
      })
      expect(await rowOf(twice)).toMatchObject({ status: "pending" })

      // A caller with no user matches only rows with no user.
      const tokenUpload = await upload("token", null)
      const list = (userId: string | null) =>
        fileRepository.listMessageAttachmentUploads({
          workspaceId,
          userId,
          subType: SUB_TYPE,
          ids: [tokenUpload, twice],
        })
      expect((await list(null)).map((row) => row.id)).toEqual([tokenUpload])
      expect((await list(owner.id)).map((row) => row.id)).toEqual([twice])
      const otherWorkspace = await fileRepository.listMessageAttachmentUploads({
        workspaceId: "1",
        userId: null,
        subType: SUB_TYPE,
        ids: [tokenUpload],
      })
      expect(otherWorkspace).toEqual([])
    } finally {
      await db
        .delete(schema.fileModel)
        .where(eq(schema.fileModel.workspaceId, workspaceId))
      await db
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, workspaceId))
      await db.delete(schema.userModel).where(eq(schema.userModel.id, owner.id))
    }
  })
})
