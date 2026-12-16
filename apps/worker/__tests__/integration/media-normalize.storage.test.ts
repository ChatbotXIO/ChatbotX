import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { db, eq } from "@chatbotx.io/database/client"
import {
  mediaLibraryFileModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { uploader } from "@chatbotx.io/filesystem"
import { createId } from "@chatbotx.io/utils"
import { MediaNormalizeJobAction } from "@chatbotx.io/worker-config"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { isFastStart } from "../../src/media-normalize/probe"
import { processMediaNormalizeJob } from "../../src/media-normalize/process-job"
import {
  assertThrowawayDatabase,
  closeDatabase,
  hasThrowawayDatabase,
} from "./support/real-database"
import { seedWorkspace } from "./support/seed"

// Opt-in: runs the real normalize job against the S3-compatible storage the
// env points at (RustFS in docker locally). Skipped unless an S3 endpoint and
// keys are set, ffmpeg with libx265 is installed, and the suite runs through
// `test:db` (throwaway database).
const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg"
const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe"
const hasS3 = Boolean(
  process.env.S3_ENDPOINT &&
    process.env.S3_ACCESS_KEY_ID &&
    process.env.S3_SECRET_ACCESS_KEY &&
    process.env.S3_BUCKET,
)
const hasHevcTools =
  spawnSync(FFMPEG, ["-version"]).status === 0 &&
  spawnSync(FFPROBE, ["-version"]).status === 0 &&
  spawnSync(FFMPEG, ["-hide_banner", "-encoders"])
    .stdout.toString()
    .includes("libx265")

const probe = (file: string) =>
  JSON.parse(
    execFileSync(FFPROBE, [
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_format",
      "-show_streams",
      file,
    ]).toString(),
  ) as {
    format: { format_name: string }
    streams: { codec_name: string; codec_type: string }[]
  }

describe.skipIf(!(hasS3 && hasHevcTools && hasThrowawayDatabase()))(
  "media normalize against real storage",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "normalize-storage-"))
    const keys: string[] = []
    let workspaceId = ""

    beforeAll(async () => {
      await assertThrowawayDatabase()
      workspaceId = (await seedWorkspace()).workspace.id
    })

    afterAll(async () => {
      for (const key of keys) {
        await uploader.deleteObject(key).catch(() => undefined)
      }
      if (workspaceId) {
        await db
          .delete(workspaceModel)
          .where(eq(workspaceModel.id, workspaceId))
      }
      rmSync(dir, { force: true, recursive: true })
      await closeDatabase()
    })

    test("re-encodes an HEVC .mov to faststart H.264 mp4 and settles the row", async () => {
      const source = join(dir, "source.mov")
      execFileSync(FFMPEG, [
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=size=320x240:rate=15:duration=2",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=2",
        "-c:v",
        "libx265",
        "-tag:v",
        "hvc1",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        source,
      ])
      const sourceKey = `public/space/${workspaceId}/media-library/it-${createId()}`
      keys.push(sourceKey)
      const bytes = readFileSync(source)
      await uploader.putObject(sourceKey, bytes, {
        ContentType: "video/quicktime",
      })

      const fileId = createId()
      await db.insert(mediaLibraryFileModel).values({
        id: fileId,
        mimeType: "video/quicktime",
        name: "source.mov",
        path: sourceKey,
        size: bytes.length,
        status: "processing",
        workspaceId,
      })

      await processMediaNormalizeJob(
        {
          data: { fileId, workspaceId },
          type: MediaNormalizeJobAction.normalizeVideo,
        },
        { attemptsMade: 0, maxAttempts: 2 },
      )

      const [row] = await db
        .select()
        .from(mediaLibraryFileModel)
        .where(eq(mediaLibraryFileModel.id, fileId))
      expect(row?.status).toBe("ready")
      expect(row?.mimeType).toBe("video/mp4")
      expect(row?.originalPath).toBe(sourceKey)
      expect(row?.path).not.toBe(sourceKey)
      expect(row?.width).toBe(320)
      expect(row?.height).toBe(240)
      expect(row?.durationMs).toBeGreaterThan(1500)
      expect(row?.durationMs).toBeLessThan(2600)
      keys.push(row?.path ?? "")

      const stored = join(dir, "stored.mp4")
      writeFileSync(stored, await uploader.getObject(row?.path ?? ""))
      const info = probe(stored)
      expect(info.format.format_name).toContain("mp4")
      expect(
        info.streams.find((s) => s.codec_type === "video")?.codec_name,
      ).toBe("h264")
      expect(await isFastStart(stored)).toBe(true)
    })
  },
)
