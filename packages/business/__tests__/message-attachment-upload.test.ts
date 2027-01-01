// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  createPending: vi.fn(),
  listUploads: vi.fn(),
  claim: vi.fn(),
  findRow: vi.fn(),
  getPresignedUpload: vi.fn(),
  headObject: vi.fn(),
  getObjectHead: vi.fn(),
  copyObject: vi.fn(),
  deleteObject: vi.fn(),
  warn: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  fileRepository: {
    listMessageAttachmentUploads: mocks.listUploads,
    claimMessageAttachmentUploads: mocks.claim,
    findByIdForWorkspace: mocks.findRow,
  },
}))

vi.mock("@chatbotx.io/filesystem", () => ({
  PRESIGNED_UPLOAD_TTL_SECONDS: 300,
  isStorageObjectMissing: (error: unknown) =>
    error instanceof Error &&
    ["NotFound", "NoSuchKey", "InvalidRange"].includes(error.name),
  isPreconditionFailed: (error: unknown) =>
    error instanceof Error && error.name === "PreconditionFailed",
  normalizeMimeType: (mimeType: string) =>
    mimeType === "image/jpg" ? "image/jpeg" : mimeType.toLowerCase(),
  guessFileTypeFromMimeType: (mimeType: string) => {
    const prefix = mimeType.split("/")[0]
    return ["image", "video", "audio"].includes(prefix) ? prefix : "file"
  },
  getImageDimensions: vi.fn(async (mimeType: string, head: Buffer) =>
    head.length > 20
      ? { mimeType, fileType: "image", width: 640, height: 480 }
      : { mimeType: "application/octet-stream", fileType: "file" },
  ),
  uploader: {
    getPresignedUpload: mocks.getPresignedUpload,
    headObject: mocks.headObject,
    getObjectHead: mocks.getObjectHead,
    copyObject: mocks.copyObject,
    deleteObject: mocks.deleteObject,
  },
}))

vi.mock("@chatbotx.io/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@chatbotx.io/utils")>()
  return { ...actual, createId: () => "up-1" }
})

vi.mock("../src/file/service", () => ({
  fileService: { createPending: mocks.createPending },
}))

vi.mock("../src/logger", () => ({
  logger: { warn: mocks.warn, error: vi.fn() },
}))

const {
  attachmentFinalPath,
  attachmentTemporaryPath,
  claimAttachmentUploads,
  copyAttachmentUploadsToFinalPlace,
  createAttachmentUpload,
  deleteTemporaryAttachmentObjects,
  resolveAttachmentUploads,
} = await import("../src/message/attachment-upload")

const FIFTY_MB = 50 * 1024 * 1024
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(40),
])

const row = (overrides: Record<string, unknown> = {}) => ({
  id: "up-1",
  workspaceId: "ws-1",
  userId: "user-1",
  status: "pending",
  path: "tmp/message-attachments/ws-1/user-1/up-1",
  fileName: "shot.png",
  mimeType: "image/png",
  ...overrides,
})

const owner = { workspaceId: "ws-1", userId: "user-1" }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getPresignedUpload.mockResolvedValue("https://s3.test/put")
  mocks.headObject.mockResolvedValue({
    ContentLength: 1234,
    ContentType: "image/png",
    ETag: '"etag-1"',
  })
  mocks.getObjectHead.mockResolvedValue(PNG)
  mocks.deleteObject.mockResolvedValue(undefined)
  mocks.copyObject.mockResolvedValue(undefined)
  mocks.claim.mockResolvedValue({ claimed: true })
})

describe("paths", () => {
  test("a member's temporary path has the user id, a token's has api", () => {
    expect(attachmentTemporaryPath({ ...owner, uploadId: "7" })).toBe(
      "tmp/message-attachments/ws-1/user-1/7",
    )
    expect(
      attachmentTemporaryPath({
        workspaceId: "ws-1",
        userId: null,
        uploadId: "7",
      }),
    ).toBe("tmp/message-attachments/ws-1/api/7")
  })

  test("the final path is under the File Manager's prefix, apart from its listed files, and unique per attempt", () => {
    expect(
      attachmentFinalPath({
        workspaceId: "ws-1",
        uploadId: "7",
        attemptId: "a1",
      }),
    ).toBe("public/space/ws-1/media-library/messages/7/a1")
  })
})

describe("createAttachmentUpload", () => {
  const request = {
    ...owner,
    fileName: "shot.png",
    mimeType: "image/jpg",
    size: 10,
  }

  test("signs the temporary path, records the owner and returns the registered type", async () => {
    const created = await createAttachmentUpload(request)

    expect(mocks.getPresignedUpload).toHaveBeenCalledWith(
      "tmp/message-attachments/ws-1/user-1/up-1",
    )
    expect(mocks.createPending).toHaveBeenCalledWith({
      id: "up-1",
      workspaceId: "ws-1",
      userId: "user-1",
      contextType: "generic",
      subType: "messageAttachment",
      path: "tmp/message-attachments/ws-1/user-1/up-1",
      fileName: "shot.png",
      mimeType: "image/jpeg",
    })
    expect(created).toMatchObject({
      uploadId: "up-1",
      uploadUrl: "https://s3.test/put",
      contentType: "image/jpeg",
      maxBytes: FIFTY_MB,
    })
    expect(Date.parse(created.expiresAt)).toBeGreaterThan(Date.now())
  })

  test("a token has no owner and uses the api segment", async () => {
    await createAttachmentUpload({ ...request, userId: null })

    expect(mocks.createPending).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: null,
        path: "tmp/message-attachments/ws-1/api/up-1",
      }),
    )
  })

  test.each([
    0,
    FIFTY_MB + 1,
  ])("refuses a size of %d before signing", async (size) => {
    await expect(
      createAttachmentUpload({ ...request, size }),
    ).rejects.toMatchObject({
      httpStatusCode: 422,
    })
    expect(mocks.getPresignedUpload).not.toHaveBeenCalled()
    expect(mocks.createPending).not.toHaveBeenCalled()
  })

  test("takes exactly 50 MB", async () => {
    await expect(
      createAttachmentUpload({ ...request, size: FIFTY_MB }),
    ).resolves.toMatchObject({ uploadId: "up-1" })
  })
})

describe("resolveAttachmentUploads", () => {
  const resolve = (userId: string | null = "user-1") =>
    resolveAttachmentUploads({
      workspaceId: "ws-1",
      userId,
      uploadIds: ["up-1"],
    })

  test("scopes the lookup to the workspace, the subtype and the caller", async () => {
    mocks.listUploads.mockResolvedValue([row()])

    await resolve("user-1")
    await resolve(null)

    expect(mocks.listUploads).toHaveBeenNthCalledWith(1, {
      workspaceId: "ws-1",
      userId: "user-1",
      subType: "messageAttachment",
      ids: ["up-1"],
    })
    expect(mocks.listUploads).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ userId: null }),
    )
  })

  test("returns the measured size, the final path, the ETag and the image size, in order", async () => {
    mocks.listUploads.mockResolvedValue([
      row({ id: "up-2", fileName: "b.png" }),
      row(),
    ])

    const uploads = await resolveAttachmentUploads({
      ...owner,
      uploadIds: ["up-1", "up-2"],
    })

    expect(uploads.map((upload) => upload.uploadId)).toEqual(["up-1", "up-2"])
    expect(uploads[0]).toMatchObject({
      name: "shot.png",
      mimeType: "image/png",
      fileType: "image",
      size: 1234,
      width: 640,
      height: 480,
      originPath: uploads[0]?.finalPath,
      temporaryPath: "tmp/message-attachments/ws-1/user-1/up-1",
      etag: '"etag-1"',
    })
    expect(
      uploads[0]?.finalPath.startsWith(
        "public/space/ws-1/media-library/messages/up-1/",
      ),
    ).toBe(true)
  })

  test("another workspace's, member's or token's upload is not found", async () => {
    mocks.listUploads.mockResolvedValue([])

    await expect(resolve()).rejects.toMatchObject({
      code: "attachmentUploadInvalid",
      data: { uploadId: "up-1", reason: "notFound" },
    })
  })

  test("a used upload answers alreadyUsed before its object is read", async () => {
    mocks.listUploads.mockResolvedValue([
      row({
        status: "uploaded",
        path: "public/space/ws-1/media-library/messages/up-1/a1",
      }),
    ])

    await expect(resolve()).rejects.toMatchObject({
      data: { reason: "alreadyUsed" },
    })
    expect(mocks.headObject).not.toHaveBeenCalled()
  })

  test("a missing object, an expired one, answers notUploaded", async () => {
    mocks.listUploads.mockResolvedValue([row()])
    mocks.headObject.mockRejectedValue(
      Object.assign(new Error("gone"), { name: "NotFound" }),
    )

    await expect(resolve()).rejects.toMatchObject({
      data: { reason: "notUploaded" },
    })
  })

  test.each([
    ["used meanwhile", { status: "uploaded" }, "alreadyUsed"],
    ["still unused", { status: "pending" }, "notUploaded"],
    ["no row", null, "notUploaded"],
  ])("a HEAD that finds the object gone of an upload %s answers %s", async (_name, found, reason) => {
    mocks.listUploads.mockResolvedValue([row()])
    mocks.headObject.mockRejectedValue(
      Object.assign(new Error("gone"), { name: "NotFound" }),
    )
    mocks.findRow.mockResolvedValue(found)

    await expect(resolve()).rejects.toMatchObject({
      data: { uploadId: "up-1", reason },
    })
    expect(mocks.findRow).toHaveBeenCalledWith({
      id: "up-1",
      workspaceId: "ws-1",
    })
  })

  test("an object that vanishes before the signature read answers alreadyUsed when claimed meanwhile", async () => {
    mocks.listUploads.mockResolvedValue([row()])
    mocks.getObjectHead.mockRejectedValue(
      Object.assign(new Error("gone"), { name: "NoSuchKey" }),
    )
    mocks.findRow.mockResolvedValue({ status: "uploaded" })

    await expect(resolve()).rejects.toMatchObject({
      data: { reason: "alreadyUsed" },
    })
  })

  test("the happy path does not re-read the row", async () => {
    mocks.listUploads.mockResolvedValue([row()])

    await resolve()

    expect(mocks.findRow).not.toHaveBeenCalled()
  })

  test("an empty object answers empty", async () => {
    mocks.listUploads.mockResolvedValue([row()])
    mocks.headObject.mockResolvedValue({ ContentLength: 0, ETag: '"e"' })

    await expect(resolve()).rejects.toMatchObject({ data: { reason: "empty" } })
  })

  test("an object over 50 MB answers tooLarge and is deleted", async () => {
    mocks.listUploads.mockResolvedValue([row()])
    mocks.headObject.mockResolvedValue({
      ContentLength: FIFTY_MB + 1,
      ContentType: "image/png",
      ETag: '"e"',
    })

    await expect(resolve()).rejects.toMatchObject({
      data: { reason: "tooLarge" },
    })
    expect(mocks.deleteObject).toHaveBeenCalledWith(row().path)
  })

  test("exactly 50 MB passes", async () => {
    mocks.listUploads.mockResolvedValue([row({ mimeType: "application/pdf" })])
    mocks.headObject.mockResolvedValue({
      ContentLength: FIFTY_MB,
      ContentType: "application/pdf",
      ETag: '"e"',
    })

    await expect(resolve()).resolves.toHaveLength(1)
  })

  test("a different stored Content-Type answers contentTypeMismatch", async () => {
    mocks.listUploads.mockResolvedValue([row()])
    mocks.headObject.mockResolvedValue({
      ContentLength: 10,
      ContentType: "binary/octet-stream",
      ETag: '"e"',
    })

    await expect(resolve()).rejects.toMatchObject({
      data: { reason: "contentTypeMismatch" },
    })
  })

  test("bytes that are not the declared image answer contentTypeMismatch", async () => {
    mocks.listUploads.mockResolvedValue([row()])
    mocks.getObjectHead.mockResolvedValue(
      Buffer.from("<html><body>not a png at all"),
    )

    await expect(resolve()).rejects.toMatchObject({
      data: { reason: "contentTypeMismatch" },
    })
  })

  test("a large image whose size cannot be read from the first bytes stays an image", async () => {
    mocks.listUploads.mockResolvedValue([row()])
    mocks.getObjectHead.mockResolvedValue(PNG.subarray(0, 12))

    const [upload] = await resolve()

    expect(upload).toMatchObject({ fileType: "image", mimeType: "image/png" })
    expect(upload?.width).toBeUndefined()
  })

  test("an unreadable image with no known signature goes out as a file", async () => {
    mocks.listUploads.mockResolvedValue([
      row({ mimeType: "image/heic", fileName: "p.heic" }),
    ])
    mocks.headObject.mockResolvedValue({
      ContentLength: 10,
      ContentType: "image/heic",
      ETag: '"e"',
    })
    mocks.getObjectHead.mockResolvedValue(Buffer.from("tiny"))

    const [upload] = await resolve()

    expect(upload).toMatchObject({
      fileType: "file",
      mimeType: "application/octet-stream",
    })
  })

  test("an SVG goes out as a file, as it is stored", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
    )
    mocks.listUploads.mockResolvedValue([
      row({ mimeType: "image/svg+xml", fileName: "logo.svg" }),
    ])
    mocks.headObject.mockResolvedValue({
      ContentLength: svg.length,
      ContentType: "image/svg+xml",
      ETag: '"e"',
    })
    mocks.getObjectHead.mockResolvedValue(svg)

    const [upload] = await resolve()

    expect(upload).toMatchObject({
      name: "logo.svg",
      fileType: "file",
      mimeType: "application/octet-stream",
    })
  })

  test("the signature read requires the ETag that was checked", async () => {
    mocks.listUploads.mockResolvedValue([row()])

    await resolve()

    expect(mocks.getObjectHead).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Number),
      { ifMatch: '"etag-1"' },
    )
  })

  test("bytes replaced between the HEAD and the signature read answer notUploaded", async () => {
    mocks.listUploads.mockResolvedValue([row()])
    mocks.getObjectHead.mockRejectedValue(
      Object.assign(new Error("412"), { name: "PreconditionFailed" }),
    )

    await expect(resolve()).rejects.toMatchObject({
      data: { reason: "notUploaded" },
    })
  })

  test("a document reads no bytes", async () => {
    mocks.listUploads.mockResolvedValue([
      row({ mimeType: "application/pdf", fileName: "a.pdf" }),
    ])
    mocks.headObject.mockResolvedValue({
      ContentLength: 10,
      ContentType: "application/pdf",
      ETag: '"e"',
    })

    await resolve()

    expect(mocks.getObjectHead).not.toHaveBeenCalled()
  })
})

describe("copy, claim and cleanup", () => {
  const upload = {
    uploadId: "up-1",
    temporaryPath: "tmp/message-attachments/ws-1/user-1/up-1",
    finalPath: "public/space/ws-1/media-library/messages/up-1/a1",
    etag: '"etag-1"',
    size: 10,
  } as never

  test("copies with the checked ETag", async () => {
    await copyAttachmentUploadsToFinalPlace({
      workspaceId: "ws-1",
      uploads: [upload],
    })

    expect(mocks.copyObject).toHaveBeenCalledWith(
      "tmp/message-attachments/ws-1/user-1/up-1",
      "public/space/ws-1/media-library/messages/up-1/a1",
      { ifMatch: '"etag-1"' },
    )
  })

  test("a file replaced after the check is refused", async () => {
    mocks.copyObject.mockRejectedValue(
      Object.assign(new Error("412"), { name: "PreconditionFailed" }),
    )

    await expect(
      copyAttachmentUploadsToFinalPlace({
        workspaceId: "ws-1",
        uploads: [upload],
      }),
    ).rejects.toMatchObject({
      data: { uploadId: "up-1", reason: "notUploaded" },
    })
    expect(mocks.claim).not.toHaveBeenCalled()
  })

  test.each([
    ["used meanwhile", { status: "uploaded" }, "alreadyUsed"],
    ["still unused", { status: "pending" }, "notUploaded"],
    ["no row", null, "notUploaded"],
  ])("a vanished temporary object of an upload %s answers %s", async (_name, found, reason) => {
    mocks.copyObject.mockRejectedValue(
      Object.assign(new Error("gone"), { name: "NoSuchKey" }),
    )
    mocks.findRow.mockResolvedValue(found)

    await expect(
      copyAttachmentUploadsToFinalPlace({
        workspaceId: "ws-1",
        uploads: [upload],
      }),
    ).rejects.toMatchObject({ data: { uploadId: "up-1", reason } })
    expect(mocks.findRow).toHaveBeenCalledWith({
      id: "up-1",
      workspaceId: "ws-1",
    })
    expect(mocks.claim).not.toHaveBeenCalled()
  })

  test("another copy error is not turned into an upload refusal", async () => {
    mocks.copyObject.mockRejectedValue(new Error("S3 down"))

    await expect(
      copyAttachmentUploadsToFinalPlace({
        workspaceId: "ws-1",
        uploads: [upload],
      }),
    ).rejects.toThrow("S3 down")
  })

  test("claims all uploads with their final path and measured size", async () => {
    await claimAttachmentUploads({ workspaceId: "ws-1", uploads: [upload] })

    expect(mocks.claim).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      subType: "messageAttachment",
      claims: [
        {
          id: "up-1",
          path: "public/space/ws-1/media-library/messages/up-1/a1",
          size: 10,
        },
      ],
    })
  })

  test("one failed copy deletes every copy of the attempt, and the original error stands", async () => {
    const other = {
      ...(upload as object),
      uploadId: "up-2",
      temporaryPath: "tmp/message-attachments/ws-1/user-1/up-2",
      finalPath: "public/space/ws-1/media-library/messages/up-2/a2",
    } as never
    mocks.copyObject.mockImplementation((source: string) =>
      source.endsWith("/up-2")
        ? Promise.reject(
            Object.assign(new Error("412"), { name: "PreconditionFailed" }),
          )
        : Promise.resolve(undefined),
    )
    mocks.deleteObject.mockRejectedValue(new Error("S3 down"))

    await expect(
      copyAttachmentUploadsToFinalPlace({
        workspaceId: "ws-1",
        uploads: [upload, other],
      }),
    ).rejects.toMatchObject({
      data: { uploadId: "up-2", reason: "notUploaded" },
    })

    // The failed one too: its copy may have landed with the response lost.
    expect(mocks.deleteObject).toHaveBeenCalledTimes(2)
    expect(mocks.deleteObject).toHaveBeenCalledWith(
      "public/space/ws-1/media-library/messages/up-1/a1",
    )
    expect(mocks.deleteObject).toHaveBeenCalledWith(
      "public/space/ws-1/media-library/messages/up-2/a2",
    )
    expect(mocks.warn).toHaveBeenCalled()
  })

  test("a copy whose response was lost is deleted too", async () => {
    mocks.copyObject.mockRejectedValue(new Error("socket hang up"))

    await expect(
      copyAttachmentUploadsToFinalPlace({
        workspaceId: "ws-1",
        uploads: [upload],
      }),
    ).rejects.toThrow("socket hang up")

    expect(mocks.deleteObject).toHaveBeenCalledWith(
      "public/space/ws-1/media-library/messages/up-1/a1",
    )
  })

  describe("a claim that throws", () => {
    test("with the rows still pending deletes the copies and rethrows the error", async () => {
      mocks.claim.mockRejectedValue(new Error("connection reset"))
      mocks.findRow.mockResolvedValue(row())

      await expect(
        claimAttachmentUploads({ workspaceId: "ws-1", uploads: [upload] }),
      ).rejects.toThrow("connection reset")

      expect(mocks.findRow).toHaveBeenCalledWith({
        id: "up-1",
        workspaceId: "ws-1",
      })
      expect(mocks.deleteObject).toHaveBeenCalledWith(
        "public/space/ws-1/media-library/messages/up-1/a1",
      )
    })

    test("with rows already pointing at this attempt's copies keeps them and goes on", async () => {
      mocks.claim.mockRejectedValue(new Error("connection reset"))
      mocks.findRow.mockResolvedValue(
        row({
          status: "uploaded",
          path: "public/space/ws-1/media-library/messages/up-1/a1",
        }),
      )

      await expect(
        claimAttachmentUploads({ workspaceId: "ws-1", uploads: [upload] }),
      ).resolves.toBeUndefined()

      expect(mocks.deleteObject).not.toHaveBeenCalled()
    })

    test("with a row used by another message deletes the copies", async () => {
      mocks.claim.mockRejectedValue(new Error("connection reset"))
      mocks.findRow.mockResolvedValue(
        row({ status: "uploaded", path: "public/space/ws-1/other/up-1/zz" }),
      )

      await expect(
        claimAttachmentUploads({ workspaceId: "ws-1", uploads: [upload] }),
      ).rejects.toThrow("connection reset")

      expect(mocks.deleteObject).toHaveBeenCalledWith(
        "public/space/ws-1/media-library/messages/up-1/a1",
      )
    })

    test("when the rows cannot be read either keeps the copies, warns and rethrows the claim error", async () => {
      mocks.claim.mockRejectedValue(new Error("connection reset"))
      mocks.findRow.mockRejectedValue(new Error("still down"))

      await expect(
        claimAttachmentUploads({ workspaceId: "ws-1", uploads: [upload] }),
      ).rejects.toThrow("connection reset")

      expect(mocks.deleteObject).not.toHaveBeenCalled()
      expect(mocks.warn).toHaveBeenCalled()
    })
  })

  test("a claim lost to another message answers alreadyUsed and deletes this attempt's copy", async () => {
    mocks.claim.mockResolvedValue({ claimed: false, uploadId: "up-1" })

    await expect(
      claimAttachmentUploads({ workspaceId: "ws-1", uploads: [upload] }),
    ).rejects.toMatchObject({
      data: { uploadId: "up-1", reason: "alreadyUsed" },
    })
    expect(mocks.deleteObject).toHaveBeenCalledWith(
      "public/space/ws-1/media-library/messages/up-1/a1",
    )
  })

  test("a failed delete of the temporary object only warns", async () => {
    mocks.deleteObject.mockRejectedValue(new Error("S3 down"))

    await expect(
      deleteTemporaryAttachmentObjects([upload]),
    ).resolves.toBeUndefined()

    expect(mocks.warn).toHaveBeenCalled()
  })
})
