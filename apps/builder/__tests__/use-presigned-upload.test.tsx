import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { usePresignedUpload } from "@/features/import/hooks/use-presigned-upload"

type Upload = ReturnType<typeof usePresignedUpload>["upload"]

const fetchMock = vi.fn()

const jsonResponse = (body: unknown, ok = true) =>
  ({ ok, json: () => Promise.resolve(body) }) as Response

const presigned = (contentType: string) =>
  jsonResponse({
    fileId: "file-1",
    presignedPostUrl: "https://storage.example.test/put",
    headers: { "Content-Type": contentType },
  })

let upload: Upload

const Probe = () => {
  upload = usePresignedUpload("1", "import", "contacts").upload
  return null
}

describe("usePresignedUpload", () => {
  let root: Root

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal("fetch", fetchMock)
    root = createRoot(document.createElement("div"))
    act(() => root.render(<Probe />))
  })

  afterEach(() => {
    act(() => root.unmount())
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  test("sends the headers the link was signed with", async () => {
    const file = new File(["a,b"], "contacts.csv", { type: "text/csv" })
    fetchMock
      .mockResolvedValueOnce(presigned("text/csv"))
      .mockResolvedValueOnce(jsonResponse({}))

    const result = await upload(file)

    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://storage.example.test/put",
      { method: "PUT", body: file, headers: { "Content-Type": "text/csv" } },
    )
    expect(result).toEqual({
      fileId: "file-1",
      fileName: "contacts.csv",
      fileSize: file.size,
      mimeType: "text/csv",
    })
  })

  test("sends the stored type, not the declared one, when they differ", async () => {
    const file = new File(["<html>"], "page.csv", { type: "text/html" })
    fetchMock
      .mockResolvedValueOnce(presigned("application/octet-stream"))
      .mockResolvedValueOnce(jsonResponse({}))

    await upload(file)

    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://storage.example.test/put",
      expect.objectContaining({
        headers: { "Content-Type": "application/octet-stream" },
      }),
    )
  })

  test("fails when the upload is refused", async () => {
    fetchMock
      .mockResolvedValueOnce(presigned("text/csv"))
      .mockResolvedValueOnce(jsonResponse({}, false))

    await expect(
      upload(new File(["a"], "a.csv", { type: "text/csv" })),
    ).rejects.toThrow("Upload failed")
  })
})
